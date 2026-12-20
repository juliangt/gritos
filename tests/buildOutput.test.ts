import { beforeAll, describe, expect, it } from 'vitest'
import { readFile, readdir } from 'node:fs/promises'
import { build, resolveConfig, type Plugin } from 'vite'
import config, {
  bakedAppIdDecision,
  parseBuildInfo,
  stampedVersion,
  VITEST_APP_ID_FIXTURE,
  type BakedAppIdDecision,
  type BuildInfo,
} from '../vite.config'
import indexHtmlSource from '../index.html?raw'
import robotsTxt from '../public/robots.txt?raw'
import manifestSource from '../public/manifest.webmanifest?raw'
import swSource from '../public/sw.js?raw'

/**
 * Regression guards for production-build issues:
 *
 * - Issue #37 (blocker): production build shipped without any Tailwind
 *   utilities. `@tailwindcss/vite` was installed but never registered in
 *   vite.config.ts, so Vite's CSS pipeline inlined the `tailwindcss` entry
 *   verbatim: the bundle kept the literal `@tailwind utilities;` directive
 *   instead of the generated utilities.
 * - Issue #40: the build shipped root-absolute asset URLs (`/assets/…`,
 *   `/favicon.svg`), which 404 on GitHub Pages project sites served under
 *   `/<repo>/`. The config now sets `base: './'` so the same build works on
 *   GitHub Pages, Netlify and nginx subpaths alike.
 * - Issue #27: the inline bootstrap script (frame-bust + anti-flash) must
 *   ship intact and stay allow-listed in the CSP meta by its sha256 hash.
 * - Issue #49: public-site basics must ship — robots.txt with the deliberate
 *   allow-all policy, og:/twitter: share meta with a relative og:image, a
 *   theme-color per color scheme and PNG/apple-touch icon fallback links.
 * - Issue #26: the CSP ships hardened — cleartext `ws:` is gone from
 *   connect-src (only `wss:` relays), `form-action 'self'` and
 *   `upgrade-insecure-requests` are set, and the referrer policy meta is
 *   present.
 * - Issue #32: the M1 debug panel is gated behind `import.meta.env.DEV` in
 *   App.tsx, so the production bundle must not contain any of it — the
 *   panel's raw join/nickname paths widen the malformed-input surface
 *   peers must tolerate. Only its absence from the emitted JS is checked
 *   here (a dev build is not produced in this suite).
 * - Issue #104 (phase 1): the PWA manifest ships. The built index.html
 *   links ./manifest.webmanifest relatively, and the manifest is
 *   standalone with relative start_url/scope and relative icon srcs so
 *   installs resolve under any subpath (GitHub Pages project sites). Every
 *   referenced icon must exist in dist/ at exactly its advertised pixel
 *   size (PNG signature + IHDR parse), and the manifest colors pin the
 *   light --gritos-bg token (the anti-flash bootstrap's fallback).
 * - Issue #104 (phase 2): the offline app shell ships. public/sw.js is
 *   rewritten at build time (gritosSwManifest in vite.config.ts, which
 *   overwrites the verbatim public copy emitted into dist/) with a
 *   content-hashed `gritos-shell-v…` cache version and the exact precache
 *   list of that build. The worker stays scope-relative (no absolute URLs,
 *   cross-origin requests untouched), answers navigations with the cached
 *   shell, deletes stale caches on activation, and is registered from the
 *   bundle — never from index.html. The phase-1 boundary guard ("no SW
 *   yet") is replaced by these dist/sw.js assertions.
 * - Issue #104 (phase 3): the CSP + bootstrap interplay survives the PWA
 *   build. The built CSP meta is byte-identical to the source one (no
 *   plugin may touch it in a build — stripCspMetaInDev is serve-only, and
 *   gritosSwManifest must never grow a transformIndexHtml); the SW
 *   registration stays inside the same-origin bundle with no inline event
 *   handlers, which is exactly what the hash-pinned `script-src` allows;
 *   the manifest theme_color aligns with the media-scoped theme-color
 *   metas (splash light, browser chrome per scheme); the precache list
 *   covers every local URL the offline document references, so a cold boot
 *   from cache needs zero non-precached resources; and the app source
 *   makes no raw network call a CSP directive would have to govern (the
 *   static stand-in for a console watch — jsdom cannot observe CSP
 *   violations; the worker's own same-origin fetch gate is pinned by the
 *   phase-2 tests above).
 * - Issue #104 (phase 4): the update flow ships as designed. The worker
 *   never calls skipWaiting() (a new deploy waits for the toast's
 *   [Reload] click, which is what activates it and triggers the
 *   activate-time cleanup), and the bundle carries the waiting-worker
 *   detection (updatefound/statechange) plus the App-level toast with its
 *   exact wording — string literals survive minification, so their
 *   presence is cheap proof the flow shipped.
 *
 * Cheap checks keep all of these from shipping again:
 *  1. the shared vite config registers the Tailwind plugin and resolves a
 *     relative base,
 *  2. a real production build emits expanded utilities (no raw directive)
 *     and a fully relative index.html,
 *  3. the built index.html keeps the frame-bust and a CSP hash that matches
 *     the actual inline script text (computed here, so any edit to the
 *     script that forgets to refresh the hash fails CI),
 *  4. the built index.html keeps the share/theme-color/icon metas of
 *     issue #49, and public/robots.txt keeps its policy (read via `?raw`
 *     against the exact bytes on disk, as in license.test.ts).
 *
 * The build runs with `write: false`: the CSS and HTML are asserted from the
 * in-memory rollup output (byte-for-byte what `vite build` writes to
 * dist/), so the test leaves no build artifacts behind. Public assets
 * (robots.txt, the icons) are copied verbatim by Vite and are not part of
 * the rollup output; robots.txt is asserted from disk below and the icons
 * are covered by the link hrefs in the HTML. The issue #104 block runs a
 * second, disk-writing build (dist/ is gitignored): the copied manifest and
 * icon PNGs only exist on disk, and their content is what installers
 * actually consume.
 */
function collectPluginNames(plugins: readonly unknown[]): string[] {
  const names: string[] = []
  for (const plugin of plugins) {
    if (plugin == null) continue
    if (Array.isArray(plugin)) {
      names.push(...collectPluginNames(plugin))
    } else if (typeof (plugin as { name?: unknown }).name === 'string') {
      names.push((plugin as { name: string }).name)
    }
  }
  return names
}

function emittedAssets(
  result: Awaited<ReturnType<typeof build>>,
): { fileName: string; source: string }[] {
  // A plain build resolves to RolldownOutput(s); the watcher variant of the
  // union only appears with `watch: true`, which this build never sets.
  const bundles = Array.isArray(result) ? result : 'output' in result ? [result] : []
  return bundles
    .flatMap((bundle) => bundle.output)
    .flatMap((asset) =>
      asset.type === 'asset'
        ? [
            {
              fileName: asset.fileName,
              source:
                typeof asset.source === 'string'
                  ? asset.source
                  : new TextDecoder().decode(asset.source),
            },
          ]
        : [],
    )
}

/** Concatenates the CSS assets of a finished production build. */
function emittedCss(result: Awaited<ReturnType<typeof build>>): string {
  const css = emittedAssets(result).filter((asset) => asset.fileName.endsWith('.css'))
  expect(css.length, 'the production build must emit at least one CSS asset').toBeGreaterThan(0)
  return css.map((asset) => asset.source).join('\n')
}

/** Concatenates the JS chunks of a finished production build. */
function emittedJs(result: Awaited<ReturnType<typeof build>>): string {
  // Unlike CSS/HTML (emitted as `asset` entries), JS comes out as rollup
  // `chunk` entries whose source lives in `code`.
  const js = Array.isArray(result) ? result : 'output' in result ? [result] : []
  const chunks = js
    .flatMap((bundle) => bundle.output)
    .filter((entry) => entry.type === 'chunk')
    .map((chunk) => chunk.code)
  expect(chunks.length, 'the production build must emit at least one JS chunk').toBeGreaterThan(0)
  return chunks.join('\n')
}

/** The transformed index.html of a finished production build. */
function emittedHtml(result: Awaited<ReturnType<typeof build>>): string {
  const html = emittedAssets(result).find((asset) => asset.fileName === 'index.html')
  if (html == null) {
    throw new Error('the production build must emit an index.html asset')
  }
  return html.source
}

/** The inline (no src) scripts of a built index.html, raw text between the tags. */
function emittedInlineScripts(html: string): string[] {
  return [...html.matchAll(/<script(?![^>]*\ssrc)[^>]*>([\s\S]*?)<\/script>/g)].map(
    (match) => match[1],
  )
}

/** The CSP `sha256-…` source expression of `text` (base64 digest), as used in the meta. */
async function cspSha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return 'sha256-' + btoa(String.fromCharCode(...new Uint8Array(digest)))
}

/** The full `<meta …>` tag whose `property` attribute is `property`, if any. */
function metaByProperty(html: string, property: string): string | undefined {
  return html.match(new RegExp(`<meta[^>]*property="${property}"[^>]*>`))?.[0]
}

/** The full `<meta …>` tag whose `name` attribute is `name`, if any. */
function metaByName(html: string, name: string): string | undefined {
  return html.match(new RegExp(`<meta[^>]*name="${name}"[^>]*>`))?.[0]
}

/**
 * Parses the PNG signature and the mandatory first (IHDR) chunk of a PNG
 * file — a ~20-line dependency-free reader for exactly what the issue #104
 * assertions need: magic bytes, pixel width/height (4-byte big-endian each,
 * at offsets 16/20), bit depth and color type.
 */
function parsePngHeader(bytes: Uint8Array): {
  width: number
  height: number
  bitDepth: number
  colorType: number
} {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  expect(
    bytes.length >= 33 && signature.every((byte, index) => bytes[index] === byte),
    'the file must start with the 8-byte PNG signature',
  ).toBe(true)
  expect(
    String.fromCharCode(...bytes.subarray(12, 16)),
    'IHDR must be the first chunk of a PNG file',
  ).toBe('IHDR')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    width: view.getUint32(16),
    height: view.getUint32(20),
    bitDepth: bytes[24],
    colorType: bytes[25],
  }
}

/** The policy text of the CSP meta tag of a built index.html. */
function cspPolicy(html: string): string {
  const meta = html.match(/<meta[^>]*Content-Security-Policy[^>]*>/)?.[0]
  expect(meta, 'the built index.html must keep the CSP meta').toBeDefined()
  return meta?.match(/content="([^"]+)"/)?.[1] ?? ''
}

/** Brace nesting depth at `index` in a comment-free CSS string (0 = unlayered top level). */
function cssBraceDepthAt(css: string, index: number): number {
  let depth = 0
  for (let i = 0; i < index; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}') depth -= 1
  }
  return depth
}

/** Extracts the body inside the balanced `{ ... }` pair starting at `openIndex`. */
function cssBalancedBlock(css: string, openIndex: number): string {
  let depth = 0
  for (let i = openIndex; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(openIndex + 1, i)
    }
  }
  throw new Error('unterminated CSS block')
}

/**
 * Vitest workers run this file under Node, but the app tsconfig ships no
 * Node types (`types: []`), so the one field needed below is declared here
 * instead of adding @types/node to the whole project.
 */
const nodeProcess = (
  globalThis as unknown as {
    process?: { env: Record<string, string | undefined> }
  }
).process

/**
 * Issue #392 (task 1) — the reviewed dynamic imports of the whole app:
 * src/lib/qrScan.ts lazily loads the jsqr QR decoder so it never rides the
 * initial bundle. CSP review conclusion, recorded here so the tripwire
 * stays armed for everything else: the split chunk is a same-origin script
 * fetch governed by script-src 'self' (no meta change needed), and the
 * offline shell already covers it — the SW precache list (gritosSwManifest)
 * includes every emitted chunk. A dynamic import anywhere else must
 * repeat this review and grow this allow-list deliberately. The
 * jsqr lazy-load pin below (issue #392, task 2) keys on this same set.
 *
 * Second entry (issue #437): src/lib/p2p/featureEngines.ts lazily loads the
 * four feature engines (board/call/fileTransfer/dmTransport) at the first
 * swarm join, so the base SDK bundle carries none of them. Same review
 * conclusion as qrScan: same-origin script chunks governed by script-src
 * 'self' (no meta change), offline coverage via the automatic SW precache
 * of every emitted chunk. Each engine loads only after an explicit user
 * action (a room join or enabling the signal channel), never at boot.
 */
const dynamicImportAllowlist = new Set(['lib/qrScan.ts', 'lib/p2p/featureEngines.ts'])

// Shared with the issue #104 phase-2 block below: the sw.js emitted by the
// in-memory build, for the deterministic-version comparison against the
// dist build (identical build inputs must inject an identical version).
let inMemorySwSource = ''

// Shared with the issue #104 phase-3 block below: the index.html and CSS of
// the same in-memory build, so those assertions compare the dist artifacts
// against the exact output of the shared plugin pipeline.
let inMemoryHtml = ''
let inMemoryCss = ''

/**
 * A quiet in-memory production build (NODE_ENV pinned exactly like the
 * blocks above) returning only the sw.js asset it emits — the harness for
 * the issue #104 phase-2 cache-version assertions.
 */
async function buildSw(plugins: Plugin[]): Promise<string> {
  const previousNodeEnv = nodeProcess?.env.NODE_ENV
  if (nodeProcess != null) nodeProcess.env.NODE_ENV = 'production'
  try {
    const result = await build({
      ...config,
      configFile: false,
      mode: 'production',
      logLevel: 'silent',
      plugins: [...(config.plugins ?? []), ...plugins],
      build: { ...config.build, write: false },
    })
    return emittedAssets(result).find((asset) => asset.fileName === 'sw.js')?.source ?? ''
  } finally {
    if (nodeProcess != null) nodeProcess.env.NODE_ENV = previousNodeEnv
  }
}

describe('production build output (issues #37, #40, #27, #49, #26, #32)', () => {
  it('registers the Tailwind Vite plugin', () => {
    const names = collectPluginNames(config.plugins ?? [])
    expect(
      names.some((name) => name.startsWith('@tailwindcss/vite')),
      'the shared vite config must register @tailwindcss/vite',
    ).toBe(true)
  })

  it('resolves a relative base (./) for subpath hosting (issue #40)', async () => {
    const resolved = await resolveConfig({ ...config, configFile: false }, 'build', 'production')
    expect(
      resolved.base,
      'the build must use a relative base so assets resolve under any subpath',
    ).toBe('./')
  })

  // Shared by the output assertions below: one production build, in memory.
  let result: Awaited<ReturnType<typeof build>>
  beforeAll(async () => {
    // Vitest runs its workers with NODE_ENV=test, which would make the
    // in-memory build resolve `import.meta.env.DEV` to `true` (dev JSX
    // transform, dev branches kept). The CLI `vite build` always runs with
    // NODE_ENV=production; pin it around the build so this suite exercises
    // the real production pipeline (issue #32 depends on it), and restore
    // it so Vitest's own assumptions stay untouched.
    const previousNodeEnv = nodeProcess?.env.NODE_ENV
    if (nodeProcess != null) nodeProcess.env.NODE_ENV = 'production'
    try {
      result = await build({
        ...config,
        // Build with exactly the imported config object (no merge with the
        // on-disk vite.config.ts), exercising the same pipeline as
        // `npm run build` minus the disk write.
        configFile: false,
        mode: 'production',
        logLevel: 'silent',
        build: { ...config.build, write: false },
      })
    } finally {
      if (nodeProcess != null) nodeProcess.env.NODE_ENV = previousNodeEnv
    }
    // Shared with the phase-2 and phase-3 blocks below (see the declarations).
    inMemorySwSource =
      emittedAssets(result).find((asset) => asset.fileName === 'sw.js')?.source ?? ''
    inMemoryHtml = emittedHtml(result)
    inMemoryCss = emittedCss(result)
  }, 120_000)

  it('emits expanded Tailwind utilities instead of the raw @tailwind directive', () => {
    const css = emittedCss(result)
    // Audit B4 — the shells are sized to the dynamic viewport, so the dvh
    // utilities must be generated from the class strings (no 100vh
    // fallback: dvh is Baseline for every browser in scope, and the B9
    // `max-h-[90dvh]` precedent is fallback-free too).
    expect(css).toContain('.h-dvh')
    expect(css).toContain('.min-h-dvh')
    // The retired utility must be gone. The needle is assembled so the
    // scanner (which reads THIS file too — proven: a whole literal here
    // made Tailwind re-emit the utility) cannot register it as a live
    // candidate and defeat its own assertion.
    const legacyUtility = ['.min-h', '-screen'].join('')
    expect(css, 'the 100vh-era utility must be gone (audit B4)').not.toContain(legacyUtility)
    expect(css).not.toContain('@tailwind utilities;')
  })

  it('emits relative (not root-absolute) asset URLs in index.html (issue #40)', () => {
    const html = emittedHtml(result)
    expect(html).toMatch(/\b(src|href)="\.\/assets\//)
    expect(html, 'root-absolute /assets/ URLs 404 under a subpath (GitHub Pages)').not.toMatch(
      /["']\/assets\//,
    )
  })

  it('references the favicon with a relative URL in index.html (issue #40)', () => {
    const html = emittedHtml(result)
    const linkTag = html.match(/<link[^>]*rel="icon"[^>]*>/)?.[0]
    expect(linkTag, 'the built index.html must keep the SVG favicon link').toBeDefined()
    const href = linkTag?.match(/href=["']([^"']+)["']/)?.[1]
    expect(href).toBeDefined()
    expect(href?.startsWith('/'), 'a root-absolute /favicon.svg 404s under a subpath').toBe(false)
    expect(href?.endsWith('favicon.svg')).toBe(true)
  })

  it('ships the frame-bust in the built index.html (issue #27)', () => {
    const html = emittedHtml(result)
    const inline = emittedInlineScripts(html)
    expect(inline, 'the bootstrap is the only inline script of the built page').toHaveLength(1)
    expect(inline[0], 'the bootstrap must refuse to run when the page is framed').toContain(
      'window.top !== window.self',
    )
    expect(inline[0], 'the framed page must show the deny warning').toContain(
      'cannot run inside a frame or iframe',
    )
  })

  it('allow-lists the inline bootstrap by the hash of its exact text (issue #27)', async () => {
    const html = emittedHtml(result)
    const inline = emittedInlineScripts(html)
    expect(inline, 'the bootstrap is the only inline script of the built page').toHaveLength(1)
    // The meta hashes the exact raw text between <script> and </script> as
    // served, so digest that very text: an edit to the bootstrap that
    // forgets to refresh the hash would be blocked by the CSP in production.
    const hash = await cspSha256(inline[0])
    const meta = html.match(/<meta[^>]*Content-Security-Policy[^>]*>/)?.[0]
    expect(meta, 'the built index.html must keep the CSP meta').toBeDefined()
    expect(meta).toContain(hash)
  })

  // --- Audit J2 (issue #166): pre-bundle boot screen + noscript fallback ---

  /** The source markup inside <div id="root">, up to the entry script tag. */
  function rootMarkup(source: string): string {
    const markup = source.match(/<div id="root">([\s\S]*?)<script type="module"/)?.[1]
    expect(markup, 'the #root element must ship the boot screen markup').toBeDefined()
    return markup as string
  }

  /** The no-JS note of the boot screen, verbatim in source and built HTML. */
  const NOSCRIPT_NOTE =
    'gritos needs JavaScript — it is a P2P chat app that runs entirely in your browser.'

  it('paints a boot screen inside #root before the bundle runs, adding no JavaScript (audit J2)', () => {
    // Nothing was painted until the JS bundle executed: a slow connection
    // left a blank canvas. The container now ships a static boot screen,
    // and the whole #root subtree stays free of any script or inline
    // handler: the document keeps exactly its original two script tags
    // (the hash-pinned head bootstrap + the module entry), so the CSP
    // story of issues #26/#27/#104 needs no new allow-listing.
    const root = rootMarkup(indexHtmlSource)
    expect(root).toContain('<div class="gritos-boot">')
    // Brand: the favicon bubble mark inline (no extra request, renders
    // offline too) plus the lowercase wordmark, matching the title and
    // og:site_name casing pinned by audit J1.
    expect(root).toContain('<svg')
    expect(root).toContain('<div class="gritos-boot-brand">gritos</div>')
    expect(root, 'the boot screen must stay script-free').not.toMatch(/<script/i)
    expect(root, 'inline handlers would trip the hash-pinned script-src').not.toMatch(
      /\son[a-z]+\s*=/i,
    )
    expect(indexHtmlSource.match(/<script\b/g)).toHaveLength(2)
  })

  it('themes the boot screen with the exact tokens, keyed off the anti-flash dark class (audit J2)', () => {
    // prefers-color-scheme would flash the wrong scheme for a user-forced
    // theme (set in-app against the OS); the html.dark class the head
    // bootstrap applied before parse is the source of truth. The colors
    // are the exact --gritos-bg/--gritos-text tokens of both schemes
    // (src/styles/index.css), so the app's first paint replaces the boot
    // screen with no background flash. dvh without a vh fallback per the
    // audit B4 convention.
    const root = rootMarkup(indexHtmlSource)
    expect(root, 'light bg is the light --gritos-bg token').toContain('background: #fafaf9;')
    expect(root, 'dark bg is the dark --gritos-bg token').toContain('background: #0c0a09;')
    expect(root, 'light text is the light --gritos-text token').toContain('color: #1c1917;')
    expect(root, 'dark text is the dark --gritos-text token').toContain('color: #fafaf9;')
    expect(root, 'the dark override keys off the bootstrap class, not the media query').toContain(
      'html.dark #root .gritos-boot {',
    )
    expect(root, 'the boot screen fills the dynamic viewport (audit B4)').toContain(
      'min-height: 100dvh;',
    )
    expect(root, 'no vh fallback may creep back in (audit B4)').not.toContain('100vh')
  })

  it('answers a no-JS visit inside #root: noscript note replaces the starting hint (audit J2)', () => {
    // With scripting disabled the note explains why nothing boots while the
    // now-false "starting…" hint hides itself: a <style> inside <noscript>
    // only becomes a real stylesheet when scripting is off — with JS
    // enabled its content is inert raw text (pinned by the built-HTML test
    // below shipping it verbatim inside the noscript element).
    const root = rootMarkup(indexHtmlSource)
    expect(root).toMatch(/<noscript>/)
    expect(root, 'the note must say what the app is and why it needs JS').toContain(NOSCRIPT_NOTE)
    expect(root).toMatch(/#root \.gritos-boot-hint\s*\{\s*display:\s*none/)
  })

  it('keeps the boot screen and the noscript note in the built index.html (audit J2)', () => {
    const html = emittedHtml(result)
    expect(html).toContain('<div class="gritos-boot">')
    expect(html).toContain(NOSCRIPT_NOTE)
    // Minified but intact: the dark override selector and both bg tokens.
    expect(html).toContain('html.dark #root .gritos-boot{')
    expect(html).toContain('background:#0c0a09')
    expect(html).toContain('background:#fafaf9')
    // Still exactly one inline script (the head bootstrap): the boot block
    // added no JavaScript to the built document either.
    expect(emittedInlineScripts(html), 'the bootstrap stays the only inline script').toHaveLength(1)
  })

  it('ships the hardened CSP and referrer policy (issue #26)', () => {
    const html = emittedHtml(result)
    const policy = cspPolicy(html)
    // Cleartext ws: is gone; only wss: remains (relays are wss: and the
    // settings validation never accepted anything else). Assert against a
    // standalone token, not a substring: guard the token with whitespace so
    // a future `ws-whatever:` cannot sneak the match back in.
    expect(policy).toContain("connect-src 'self' wss:")
    expect(policy, 'cleartext ws: must not appear as a standalone token').not.toMatch(
      /(^|\s)ws:(\s|$)/,
    )
    expect(policy).toContain("form-action 'self'")
    expect(policy).toContain('upgrade-insecure-requests')
    // Outbound links already use rel="noopener noreferrer"; the meta closes
    // every other referrer path.
    expect(metaByName(html, 'referrer')).toMatch(/content="no-referrer"/)
  })

  it('ships og: share meta with a relative image (issue #49)', () => {
    const html = emittedHtml(result)
    expect(metaByProperty(html, 'og:type')).toMatch(/content="website"/)
    expect(metaByProperty(html, 'og:site_name')).toMatch(/content="gritos"/)
    const title = metaByProperty(html, 'og:title')
    expect(title, 'og:title must be present').toBeDefined()
    expect(title).toMatch(/content="gritos/)
    const description = metaByProperty(html, 'og:description')
    expect(description, 'og:description must be present').toBeDefined()
    expect(description).toContain('serverless P2P chat')
    const image = metaByProperty(html, 'og:image')
    expect(image, 'og:image must be present').toBeDefined()
    expect(image).toContain('content="./apple-touch-icon.png"')
    expect(image, 'a root-absolute og:image 404s under a subpath (GitHub Pages)').not.toContain(
      'content="/',
    )
  })

  it('ships the twitter:card meta (issue #49)', () => {
    const html = emittedHtml(result)
    expect(metaByName(html, 'twitter:card')).toMatch(/content="summary"/)
  })

  it('opts the layout viewport into keyboard resize (audit B4)', () => {
    const html = emittedHtml(result)
    // Chromium/Android overlays the on-screen keyboard on the layout
    // viewport by default (resizes-visual); interactive-widget=resizes-
    // content shrinks it — and with it 100dvh — so the h-dvh chat shell
    // keeps its composer above the keyboard. Ignored where unsupported
    // (Firefox/Android already resizes; iOS keeps visual-viewport
    // panning), so the pin is safe to carry everywhere. Audit B5 appended
    // the viewport-fit=cover key to the same meta: it is what makes the
    // env(safe-area-inset-*) values of the safe-area utilities
    // (src/styles/index.css) resolve at all under a display cutout.
    expect(metaByName(html, 'viewport')).toMatch(
      /content="width=device-width, initial-scale=1\.0, interactive-widget=resizes-content, viewport-fit=cover"/,
    )
  })

  it('reserves the display cutouts with safe-area insets (audit B5)', () => {
    const css = inMemoryCss
    // The four env() insets are the whole mechanism (src/styles/index.css):
    // max() keeps the surface's previous padding as the floor and grows to
    // the notch/home-indicator inset where one exists (standalone mode with
    // viewport-fit=cover); everywhere else env() is 0 and the floor wins.
    expect(css).toContain('env(safe-area-inset-top)')
    expect(css).toContain('env(safe-area-inset-bottom)')
    expect(css).toContain('env(safe-area-inset-left)')
    expect(css).toContain('env(safe-area-inset-right)')
    // ...and they must be reachable through the utility classes the
    // components actually render (the split py-2 / py-12 paddings of the
    // chat headers, the composer and the onboarding main, plus the drawer
    // overlay's landscape insets). The needles are assembled like the
    // legacy one above so the candidate scanner (which reads THIS file
    // too) cannot register them as live class strings and defeat the
    // assertion.
    const utilities = [
      ['.pt-safe', '-2'].join(''),
      ['.pt-safe', '-12'].join(''),
      ['.pb-safe', '-2'].join(''),
      ['.pl', '-safe'].join(''),
      ['.pr', '-safe'].join(''),
    ]
    for (const utility of utilities) {
      expect(css, `${utility} must ship in the generated stylesheet`).toContain(utility)
    }
  })

  it('positions the update toast below the top cutout on phone-class viewports (audit B10)', () => {
    const css = inMemoryCss
    // UpdateToast renders `compact-shell:top-safe-24` (src/components/
    // common/UpdateToast.tsx): the toast must sit below the header's
    // interactive row in drawer-mode viewports, offset by the SAME top
    // inset the header grows by. compact-shell is the @custom-variant
    // mirroring ChatLayout's MOBILE_QUERY (audit B8: ≤960 px wide OR
    // ≤500 px tall), so a landscape phone (844×390) is covered too. The
    // needle is assembled like the B5 ones above so the candidate scanner
    // (which reads THIS file too) cannot register it as a live class
    // string, and the selector is the escaped one Tailwind emits under the
    // compact-shell media query.
    const selector = ['.compact-shell\\:top', '-safe-24'].join('')
    expect(css, `${selector} must ship in the generated stylesheet`).toContain(selector)
    // The variant must carry BOTH clauses of the B8 query (width OR height).
    // Minified CSS drops the spaces around the comma, so normalize first.
    expect(css.replace(/\s/g, '')).toContain('@media(max-width:960px),(max-height:500px)')
    // And the rule must be the ADDITIVE form (calc(env + spacing), not the
    // B5 max() floor) — max() would let a tall notch swallow the 96 px
    // offset and slide the toast back over the header controls.
    expect(css).toContain('calc(env(safe-area-inset-top)')
  })

  it('enforces a >= 16px editable-control floor on coarse pointers (issue #310)', async () => {
    // Strip whitespace so assertions survive CSS minification formatting.
    const compactCss = inMemoryCss.replace(/\s+/g, '')
    // Built CSS may also contain Tailwind's layered `pointer-coarse:*` block
    // inside `@layer utilities`; locate the unlayered editable-control floor.
    const coarseBlocks = [...compactCss.matchAll(/@media\(pointer:coarse\)\{/g)].map((match) => ({
      index: match.index ?? -1,
      body: cssBalancedBlock(compactCss, (match.index ?? 0) + match[0].length - 1),
    }))
    const floorBlock = coarseBlocks.find((block) => block.body.includes('font-size:max(1rem,16px)'))
    expect(
      floorBlock,
      'the built CSS must emit a @media (pointer: coarse) block with the 16px floor',
    ).toBeDefined()
    expect(
      cssBraceDepthAt(compactCss, floorBlock!.index),
      'the emitted @media (pointer: coarse) floor must stay unlayered so it beats @layer utilities',
    ).toBe(0)

    // Normalize optional attribute quotes (the CSS bundler strips `'...'`).
    const normalizedBody = floorBlock!.body.replace(/['"]/g, '')
    const baseMatch = normalizedBody.match(
      /(input(?::not\(\[type=[a-z]+\]\))+),textarea,select\{font-size:max\(1rem,16px\)/,
    )
    expect(
      baseMatch,
      'editable input, textarea and select must enforce font-size: max(1rem, 16px)',
    ).not.toBeNull()
    const inputSelector = baseMatch![1]
    for (const excluded of [
      'checkbox',
      'radio',
      'file',
      'range',
      'hidden',
      'button',
      'submit',
      'reset',
    ]) {
      expect(
        inputSelector,
        `non-editable input[type=${excluded}] must be excluded from the touch floor`,
      ).toContain(`:not([type=${excluded}])`)
    }
    expect(
      normalizedBody,
      '.text-base editable controls and StyledSelect (.text-base > select) must preserve Large scaling via var(--text-base)',
    ).toMatch(
      /input(?::not\(\[type=[a-z]+\]\))+\.text-base,textarea\.text-base,select\.text-base,\.text-base>select\{font-size:max\(1rem,16px,var\(--text-base\)\)/,
    )

    // Source-level cascade check: `@media (pointer: coarse)` in
    // src/styles/index.css must live outside `@layer base` / `@layer utilities`
    // (brace depth 0) so Tailwind v4 keeps it unlayered and able to outrank
    // `.text-sm` / `.text-xs` and `html[data-textsize='s']`.
    const stylesCss = new TextDecoder().decode(
      await readFile(new URL('../src/styles/index.css', import.meta.url)),
    )
    const commentFreeSource = stylesCss.replace(/\/\*[\s\S]*?\*\//g, '')
    const sourceMatch = commentFreeSource.match(/@media\s*\(\s*pointer\s*:\s*coarse\s*\)/)
    expect(sourceMatch, 'src/styles/index.css must declare @media (pointer: coarse)').not.toBeNull()
    expect(
      cssBraceDepthAt(commentFreeSource, sourceMatch!.index ?? -1),
      '@media (pointer: coarse) in src/styles/index.css must be unlayered (not inside @layer base or @layer utilities)',
    ).toBe(0)
  })

  it('keeps the built viewport meta zoom-friendly without blocking pinch-zoom (issue #310)', () => {
    // WCAG 1.4.4: iOS focus auto-zoom is prevented via the >= 16px CSS floor
    // above, never by locking the viewport with maximum-scale or user-scalable=no.
    const viewport = metaByName(inMemoryHtml, 'viewport')
    expect(viewport, 'the built index.html must keep the viewport meta').toBeDefined()
    expect(viewport, 'viewport meta must not set maximum-scale').not.toMatch(/maximum-scale/i)
    expect(viewport, 'viewport meta must not disable user scaling').not.toMatch(
      /user-scalable\s*=\s*no/i,
    )
  })

  it('declares a theme-color for each color scheme (issue #49)', () => {
    const html = emittedHtml(result)
    expect(
      [...html.matchAll(/<meta[^>]*name="theme-color"[^>]*>/g)],
      'exactly one theme-color meta per scheme',
    ).toHaveLength(2)
    const light = html.match(
      /<meta[^>]*name="theme-color"[^>]*media="\(prefers-color-scheme: light\)"[^>]*>/,
    )?.[0]
    const dark = html.match(
      /<meta[^>]*name="theme-color"[^>]*media="\(prefers-color-scheme: dark\)"[^>]*>/,
    )?.[0]
    expect(light, 'a light-scheme theme-color must be present').toBeDefined()
    expect(dark, 'a dark-scheme theme-color must be present').toBeDefined()
    // The colors must match the theme tokens in src/styles/index.css.
    expect(light).toContain('content="#fafaf9"')
    expect(dark).toContain('content="#0c0a09"')
  })

  it('links the PNG favicon and apple-touch-icon fallbacks relatively (issue #49)', () => {
    const html = emittedHtml(result)
    const png = html.match(/<link[^>]*rel="icon"[^>]*type="image\/png"[^>]*>/)?.[0]
    expect(png, 'a 32px PNG favicon fallback must be linked').toBeDefined()
    expect(png).toContain('href="./favicon-32.png"')
    const apple = html.match(/<link[^>]*rel="apple-touch-icon"[^>]*>/)?.[0]
    expect(apple, 'an apple-touch-icon must be linked').toBeDefined()
    expect(apple).toContain('href="./apple-touch-icon.png"')
  })

  it('eliminates the ?debug panel from the emitted JS (issue #32)', () => {
    const js = emittedJs(result)
    // Sanity first: the chunks are the real app code, not an empty shell.
    expect(js).toContain("You're the first one here — share the room name so people can join.")
    // Unique DebugPanel strings: App.tsx gates the panel behind
    // `import.meta.env.DEV`, so tree-shaking must drop the module entirely
    // (absent code cannot render, which is stronger than a hidden flag).
    expect(js, 'the debug panel must not ship to production (issue #32)').not.toContain(
      'debug panel',
    )
    expect(js, 'the debug panel test-chat button must not ship').not.toContain('Send test chat')
  })
})

describe('robots.txt (issue #49)', () => {
  it('ships the deliberate allow-all policy from public/', () => {
    expect(robotsTxt).toMatch(/^User-agent: \*$/m)
    expect(robotsTxt).toMatch(/^Allow: \/$/m)
    expect(robotsTxt, 'nothing is disallowed: room names live only in URL fragments').not.toMatch(
      /^Disallow:/m,
    )
  })
})

describe('PWA manifest, icons + service worker (issue #104)', () => {
  interface ManifestIcon {
    src: string
    sizes: string
    purpose: string
  }

  interface WebManifest {
    name: string
    short_name: string
    description: string
    id: string
    lang: string
    dir: string
    display: string
    orientation: string
    categories: string[]
    start_url: string
    scope: string
    theme_color: string
    background_color: string
    icons: ManifestIcon[]
  }

  // Filled by the beforeAll: the disk state that installers actually
  // consume (unlike the in-memory build of the block above).
  let built: Awaited<ReturnType<typeof build>>
  let dist: URL
  let distHtml = ''
  let distManifest = ''
  let manifest: WebManifest
  const iconBytes = new Map<string, Uint8Array>()

  // Phase 2 (issue #104): the injected service worker of the dist build,
  // parsed once for the assertions below.
  let distSw = ''
  let cacheVersion = ''
  let precacheUrls: string[] = []

  beforeAll(async () => {
    // Same NODE_ENV pin as the in-memory build above: exercise the real
    // production pipeline. This build writes (the Vite default) so public/
    // — the manifest and the icons — is copied into the gitignored dist/.
    const previousNodeEnv = nodeProcess?.env.NODE_ENV
    if (nodeProcess != null) nodeProcess.env.NODE_ENV = 'production'
    try {
      built = await build({ ...config, configFile: false, mode: 'production', logLevel: 'silent' })
    } finally {
      if (nodeProcess != null) nodeProcess.env.NODE_ENV = previousNodeEnv
    }
    dist = new URL('../dist/', import.meta.url)
    const decode = new TextDecoder()
    distHtml = decode.decode(await readFile(new URL('index.html', dist)))
    distManifest = decode.decode(await readFile(new URL('manifest.webmanifest', dist)))
    manifest = JSON.parse(distManifest) as WebManifest
    for (const icon of manifest.icons) {
      iconBytes.set(icon.src, await readFile(new URL(icon.src, dist)))
    }
    distSw = decode.decode(await readFile(new URL('sw.js', dist)))
    cacheVersion = distSw.match(/const CACHE_VERSION = '([^']+)'/)?.[1] ?? ''
    // Greedy to the end of the line: the injected value must BE the array,
    // not an array nested inside a leftover placeholder literal.
    precacheUrls = JSON.parse(
      distSw.match(/const PRECACHE_URLS = (\[.*\])/)?.[1] ?? '[]',
    ) as string[]
  }, 120_000)

  it('links ./manifest.webmanifest from the built index.html with a relative URL', () => {
    const link = distHtml.match(/<link[^>]*rel="manifest"[^>]*>/)?.[0]
    expect(link, 'the built index.html must link the PWA manifest').toBeDefined()
    expect(link).toContain('href="./manifest.webmanifest"')
    expect(link, 'a root-absolute manifest href 404s under a subpath (GitHub Pages)').not.toContain(
      'href="/',
    )
  })

  it('copies the manifest from public/ verbatim into dist/', () => {
    // Vite copies public/ as-is; byte equality proves the shipped manifest
    // is exactly the reviewed file (and grounds the ?raw import above).
    expect(distManifest).toBe(manifestSource)
  })

  it('names the app and installs standalone from fully relative URLs', () => {
    // Audit J1: the brand is lowercase everywhere (title, og:site_name) —
    // the manifest follows, so the install prompt matches the product.
    expect(manifest.name, 'the install prompt name').toBe('gritos')
    expect(manifest.short_name).toBe('gritos')
    expect(manifest.display).toBe('standalone')
    // start_url and scope resolve against the manifest URL, so './' keeps
    // installs working from GitHub Pages project sites (/<repo>/) too —
    // the acceptance criterion of issue #104.
    expect(manifest.start_url).toBe('./')
    expect(manifest.scope).toBe('./')
    // Audit J1: the app identity resolves against the manifest URL like
    // start_url/scope, so a moved deployment keeps its installed identity.
    expect(manifest.id).toBe('./')
    // No origin-pinned URLs anywhere: they would break deployments that
    // move between paths or domains.
    expect(distManifest).not.toMatch(/https?:\/\//)
    expect(distManifest, 'no root-absolute URL fields').not.toMatch(/"(start_url|scope|id)": "\//)
  })

  it('declares pure-metadata: description, lang, dir, orientation, categories (audit J1)', () => {
    // The description mirrors the <meta name="description"> of index.html
    // (same text, both must track the product blurb).
    expect(manifest.description).toBe(
      'gritos — serverless P2P chat: no accounts, end-to-end encryption, ephemeral. Messages travel directly between browsers.',
    )
    // Language/direction mirror <html lang="en"> (LTR): the UI is English
    // (issue #121) and no translation flips the writing direction.
    expect(manifest.lang).toBe('en')
    expect(manifest.dir).toBe('ltr')
    // A chat app works in any orientation; leaving it unset lets some
    // browsers default to lock portrait on installed builds, so declare
    // 'any' explicitly.
    expect(manifest.orientation).toBe('any')
    // Store/launcher categorization.
    expect(manifest.categories).toEqual(['social', 'communication'])
  })

  it('pins theme_color and background_color to the light surface token', () => {
    // Manifest colors are single values (unlike the media-scoped metas of
    // issue #49); light --gritos-bg is the anti-flash bootstrap's fallback,
    // so the splash and standalone chrome match the default first paint.
    // Phase 3 (issue #104) kept this split — the dark browser chrome stays
    // with the dark meta — and pins the cross-alignment below.
    expect(manifest.theme_color).toBe('#fafaf9')
    expect(manifest.background_color).toBe('#fafaf9')
  })

  it('declares 192/512 any icons plus a maskable variant', () => {
    const sizes = manifest.icons.map((icon) => icon.sizes)
    expect(sizes, 'both raster sizes launchers look for').toEqual(
      expect.arrayContaining(['192x192', '512x512']),
    )
    const purposes = manifest.icons.map((icon) => icon.purpose)
    expect(purposes).toContain('any')
    expect(
      purposes.some((purpose) => purpose.split(' ').includes('maskable')),
      'Android launcher masks need a maskable icon',
    ).toBe(true)
  })

  it('references only relative icon srcs, and every file exists in dist/', () => {
    expect(manifest.icons.length).toBeGreaterThan(0)
    for (const icon of manifest.icons) {
      expect(
        icon.src.startsWith('/'),
        `root-absolute icon src ${icon.src} 404s under a subpath`,
      ).toBe(false)
      expect(icon.src.startsWith('./'), `icon src ${icon.src} must be relative`).toBe(true)
      expect(
        iconBytes.get(icon.src),
        `the manifest icon ${icon.src} must exist in dist/`,
      ).toBeInstanceOf(Uint8Array)
    }
  })

  it('emits PNG icons matching their advertised pixel sizes exactly', () => {
    for (const icon of manifest.icons) {
      const bytes = iconBytes.get(icon.src)
      expect(bytes).toBeInstanceOf(Uint8Array)
      const header = parsePngHeader(bytes as Uint8Array)
      const [width, height] = icon.sizes.split('x').map(Number)
      expect([header.width, header.height], `${icon.src} pixel dimensions`).toEqual([width, height])
      expect(header.bitDepth, `${icon.src} bit depth`).toBe(8)
      expect(header.colorType, `${icon.src} color type (truecolor + alpha)`).toBe(6)
    }
  })

  it('registers the shell service worker from the bundle (issue #104, phase 2)', () => {
    // The phase-1 boundary guard ("no SW yet"), reversed: the registration
    // ships in the JS bundle (src/lib/pwa/registerSw.ts, wired from
    // main.tsx), while index.html itself must not reference sw.js at all.
    expect(emittedJs(built), 'the production bundle must register the worker').toContain(
      'serviceWorker',
    )
    expect(emittedJs(built)).toContain('./sw.js')
    expect(distHtml, 'index.html must not reference the worker directly').not.toContain('sw.js')
  })

  it('ships dist/sw.js with the build-time placeholders injected', () => {
    expect(distSw, 'the placeholders must be rewritten into the dist copy').not.toContain(
      '__GRITOS_',
    )
    expect(cacheVersion, 'content-hashed cache version format').toMatch(
      /^gritos-shell-v[0-9a-f]{12}$/,
    )
    // The offline document, the manifest and the static assets are pinned
    // relatively — resolved against the worker URL, subpath-safe (issue #40).
    expect(precacheUrls).toContain('./')
    expect(precacheUrls).toContain('./index.html')
    expect(precacheUrls).toContain('./manifest.webmanifest')
  })

  it('precache list covers exactly the served files of dist/', async () => {
    // './' and './index.html' cache the same document under both keys, and
    // sw.js itself carries no entry (it is the updater, not payload): the
    // deduplicated list must equal the dist walk. This is what keeps the
    // explicitly enumerated SW_PUBLIC_ASSETS honest — a public/ file added
    // without updating that list fails here.
    const listed = [
      ...new Set(precacheUrls.map((url) => (url === './' ? 'index.html' : url.slice(2)))),
    ].sort()
    const distDir = decodeURIComponent(dist.pathname).replace(/\/$/, '')
    const served = (await readdir(distDir, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const parent = entry.parentPath.slice(distDir.length + 1)
        return parent === '' ? entry.name : `${parent}/${entry.name}`
      })
      .filter((file) => file !== 'sw.js')
      .sort()
    expect(
      listed,
      'the worker must precache every served file — and nothing that does not exist',
    ).toEqual(served)
  })

  it('touches only scope-relative URLs: no absolute targets anywhere', () => {
    expect(
      distSw,
      'no absolute fetch targets: cross-origin traffic (the wss: relays) is none of the worker business',
    ).not.toMatch(/https?:\/\//)
    expect(distSw, 'the same-origin gate must run before any respondWith').toContain(
      'url.origin !== self.location.origin',
    )
  })

  it('answers navigations with the cached shell and deletes stale caches on activation', () => {
    expect(distSw, 'navigations get the offline shell').toContain("caches.match('./index.html')")
    expect(distSw).toContain("request.mode === 'navigate'")
    expect(distSw, 'stale gritos-shell caches must be deleted on activation').toContain(
      "startsWith('gritos-shell-')",
    )
    expect(distSw).toContain('caches.delete')
  })

  it('injects a deterministic cache version for identical build inputs', () => {
    const version = inMemorySwSource.match(/const CACHE_VERSION = '([^']+)'/)?.[1]
    expect(version, 'the in-memory build and the dist build must agree').toBe(cacheVersion)
  })

  it('busts the cache version when the build content changes', async () => {
    // One extra emitted asset → one extra precached URL → a new version, so
    // a deploy always replaces (and cleans) the previous cache on activation.
    const changed = await buildSw([
      {
        name: 'version-canary',
        generateBundle() {
          this.emitFile({ type: 'asset', fileName: 'version-canary.txt', source: 'bump' })
        },
      },
    ])
    const version = changed.match(/const CACHE_VERSION = '([^']+)'/)?.[1]
    expect(version, 'the canary build must still inject a version').toBeDefined()
    expect(version, 'changed content must change the cache version').not.toBe(cacheVersion)
  }, 120_000)

  it('keeps the dev server SW-free (stripCspMetaInDev philosophy)', async () => {
    const serve = await resolveConfig({ ...config, configFile: false }, 'serve', 'development')
    expect(
      collectPluginNames(serve.plugins),
      'the dev server must not load the SW manifest plugin',
    ).not.toContain('gritos-sw-manifest')
    const prod = await resolveConfig({ ...config, configFile: false }, 'build', 'production')
    expect(collectPluginNames(prod.plugins)).toContain('gritos-sw-manifest')
  })

  // --- Phase 3 (issue #104): CSP + bootstrap interplay ---

  it('ships the CSP meta byte-identical from source into every build (issue #104, phase 3)', () => {
    const source = indexHtmlSource.match(/<meta[^>]*Content-Security-Policy[^>]*>/)?.[0]
    expect(source, 'the source index.html must keep the CSP meta').toBeDefined()
    // Both the dist artifact and the in-memory build (the same plugin
    // pipeline minus the disk write) must carry the meta untouched:
    // stripCspMetaInDev applies to serve only, and gritosSwManifest must
    // never grow a transformIndexHtml that mangles it in a build.
    expect(distHtml.match(/<meta[^>]*Content-Security-Policy[^>]*>/)?.[0]).toBe(source)
    expect(inMemoryHtml.match(/<meta[^>]*Content-Security-Policy[^>]*>/)?.[0]).toBe(source)
  })

  it('keeps the SW registration inside the same-origin bundle (issue #104, phase 3)', () => {
    // `script-src 'self'` plus one hash-pinned inline script: anything
    // else — an inline on*= handler or a second, injected script tag —
    // would be blocked in production. The registration is bundled
    // ('./sw.js' lives in the emitted chunks, per the phase-2 test above),
    // so 'self' covers it with no CSP change.
    expect(distHtml, 'inline event handlers trip the hash-pinned script-src').not.toMatch(
      /\son[a-z]+\s*=/i,
    )
    const scripts = [...distHtml.matchAll(/<script\b[^>]*>/g)].map((tag) => tag[0])
    expect(scripts, 'the hashed bootstrap and the bundle entry, nothing else').toHaveLength(2)
    const withSrc = scripts.filter((tag) => /\ssrc=/.test(tag))
    expect(withSrc).toHaveLength(1)
    expect(withSrc[0], 'the entry must be same-origin and subpath-safe').toMatch(
      /\ssrc="\.\/assets\//,
    )
    expect(
      emittedJs(built),
      'the worker is registered from the bundle, not the document',
    ).toContain('./sw.js')
  })

  it('aligns manifest theme_color with the theme tokens and their metas (issue #104, phase 3)', () => {
    // The phase-3 alignment: a manifest color cannot be media-scoped, so
    // theme_color/background_color own the standalone splash and launcher
    // chrome with the light surface token (--gritos-bg #fafaf9, the
    // anti-flash fallback), while the issue-#49 metas keep the browser
    // chrome per scheme — dark (#0c0a09) included. Both sets pinned
    // together so neither can drift from the tokens silently.
    expect(manifest.theme_color).toBe('#fafaf9')
    const light = distHtml.match(
      /<meta[^>]*name="theme-color"[^>]*prefers-color-scheme: light[^>]*>/,
    )?.[0]
    const dark = distHtml.match(
      /<meta[^>]*name="theme-color"[^>]*prefers-color-scheme: dark[^>]*>/,
    )?.[0]
    expect(light, 'the light-scheme meta must be present').toBeDefined()
    expect(dark, 'the dark-scheme meta must be present').toBeDefined()
    const lightColor = light?.match(/content="([^"]+)"/)?.[1]
    const darkColor = dark?.match(/content="([^"]+)"/)?.[1]
    expect(lightColor, 'the splash color is the light token, same as the light meta').toBe(
      '#fafaf9',
    )
    expect(darkColor, 'the dark browser chrome keeps its own token').toBe('#0c0a09')
  })

  it('precache list covers every local URL the offline shell references (issue #104, phase 3)', () => {
    // Static proof of a cold offline boot with zero non-precached
    // resources: the precached document ('./index.html', pinned in phase
    // 2) plus every src/href it references must all be cache hits — a
    // single gap is a white screen with no network.
    const refs = [...distHtml.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((match) => match[1])
    const local = refs.filter((url) => url.startsWith('./'))
    expect(
      local.length,
      'the shell must reference local assets for this check to mean anything',
    ).toBeGreaterThan(0)
    const precache = new Set(precacheUrls)
    for (const url of local) {
      expect(precache.has(url), `${url} is referenced by the offline shell but not precached`).toBe(
        true,
      )
    }
    // And the one shipped asset that can pull in further runtime loads —
    // the stylesheet — must reference nothing but data: URIs (generated
    // QR codes included): no font or image fetch the precache cannot answer.
    for (const match of inMemoryCss.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g)) {
      expect(
        match[2].startsWith('data:'),
        `a non-data url() in CSS breaks the offline shell: ${match[2]}`,
      ).toBe(true)
    }
  })

  it('makes no raw network call a CSP directive would have to govern (issue #104, phase 3)', async () => {
    // Static audit standing in for a console watch (CSP violations are not
    // observable in jsdom): the app source must contain none of the
    // primitives a CSP directive governs — fetch, XHR, WebSocket,
    // EventSource, workers, sendBeacon, dynamic import. If one ever lands,
    // this fails and forces a review of the CSP meta in index.html; the
    // single reviewed exception (qrScan's lazy jsqr chunk, issue #392) is
    // allow-listed by file below, with the review's conclusion recorded
    // there. With the audit green, everything the app reaches at boot is
    // already covered: same-origin shell assets (default-src/script-src/
    // style-src 'self'; offline coverage is the precache test above), the
    // './sw.js' registration (same-origin; phase-2 test), Trystero relay
    // sockets — user-set URLs validated to wss: only (validateSettings.ts,
    // NetworkTab) — allowed by connect-src wss:, WebRTC (not governed by
    // CSP) and data: URIs for generated QR codes (img-src data:). The
    // worker's fetch handler is same-origin-gated on top (phase-2 tests),
    // so it never relays anything this audit does not see.
    const srcPath = decodeURIComponent(new URL('../src/', import.meta.url).pathname).replace(
      /\/$/,
      '',
    )
    const files = (await readdir(srcPath, { recursive: true, withFileTypes: true })).filter(
      (entry) => entry.isFile() && /\.(ts|tsx|css)$/.test(entry.name),
    )
    expect(files.length, 'the audit must have walked the real source tree').toBeGreaterThan(20)
    expect(
      files.some((entry) => entry.name === 'registerSw.ts'),
      'the registration module — the one network touch — must be part of the walk',
    ).toBe(true)
    const forbidden =
      /\bnew\s+(?:WebSocket|SharedWorker|Worker|EventSource)\b|\bXMLHttpRequest\b|\bsendBeacon\s*\(|\bfetch\s*\(|\bimport\s*\(/
    // The same audit WITHOUT the dynamic-import primitive: the per-file
    // pattern for the one REVIEWED allow-list entry below.
    const forbiddenMinusDynamicImport =
      /\bnew\s+(?:WebSocket|SharedWorker|Worker|EventSource)\b|\bXMLHttpRequest\b|\bsendBeacon\s*\(|\bfetch\s*\(/
    // Issue #392 (task 1) — the allow-list above is the single reviewed
    // entry; the jsqr lazy-load pin below keeps the decoder itself behind
    // that one dynamic import.
    for (const entry of files) {
      const parent = entry.parentPath.slice(srcPath.length + 1)
      const relative = parent === '' ? entry.name : `${parent}/${entry.name}`
      const source = await readFile(`${srcPath}/${relative}`, 'utf8')
      const pattern = dynamicImportAllowlist.has(relative)
        ? forbiddenMinusDynamicImport
        : forbidden
      expect(
        source,
        `raw network primitive in src/${relative} — review the CSP meta in index.html`,
      ).not.toMatch(pattern)
    }
  })

  // --- Phase 4 (issue #104): update flow ---

  it('leaves new versions waiting for the toast reload — no skipWaiting call anywhere (issue #104, phase 4)', () => {
    // The phase-4 decision: the worker never calls skipWaiting(), so a new
    // deploy installs and WAITS while the page's toast ("New version
    // available — [Reload]") offers the swap; location.reload() is what
    // activates it. Pinning the shipped dist copy AND the public/ source it
    // is generated from: a re-added skipWaiting() would swap the shell
    // under a live chat session with no consent, exactly what the toast
    // exists to prevent (the source comment documenting the decision is
    // allowed; the call is not). The version-bust interplay above still
    // holds — the digest hashes this source, so the no-skipWaiting rewrite
    // bumped the cache version like any content change.
    expect(distSw, 'a waiting worker is the update toast whole job').not.toContain('skipWaiting(')
    expect(swSource, 'the dist copy is generated from this source').not.toContain('skipWaiting(')
    // activate-time cleanup and the first-visit claim stay exactly as
    // designed in phase 2.
    expect(distSw).toContain("startsWith('gritos-shell-')")
    expect(distSw).toContain('clients.claim')
  })

  it('ships the waiting-worker detection and the toast in the bundle (issue #104, phase 4)', () => {
    // Minification mangles identifiers but never string literals: the
    // update-flow event names and the toast's exact wording must survive
    // into the emitted chunks (the toast is mounted unconditionally from
    // App, not dev-gated).
    const js = emittedJs(built)
    expect(js, 'the registration must watch for updatefound installs').toContain('updatefound')
    expect(js, 'and for the install worker statechange transitions').toContain('statechange')
    expect(js, 'the App-level toast ships with its exact wording').toContain(
      'New version available',
    )
    expect(js, 'the reload action of the toast').toContain('Reload')
  })
})

/**
 * Issue #325 — the baked appId contract. Trystero's appId is the
 * peer-discovery namespace (src/lib/p2p/appId.ts), and Vite bakes it into
 * the bundle at build time. A MISSING value is loud (#90: joins fail at
 * runtime with MissingAppIdError), but a WRONG-but-present value is
 * silent: a build carrying a different appId connects to its relays fine
 * and then never discovers peers from any other build — every tab sits at
 * "0 peers" forever, with no error anywhere. That was #325's failure mode:
 * a build started from an environment where vitest had exported the
 * `test.env` fixture into `process.env` baked `gritos-app-v1`, because
 * Vite's env resolution gives `process.env` the highest priority. The
 * fixture literal is therefore the contamination fingerprint. Task 1 put
 * the gritos-app-id-guard plugin into vite.config.ts; this block pins the
 * contract it must honor:
 *
 *  1. the pure decision matrix (bakedAppIdDecision) — skip missing/blank,
 *     warn on the fixture under vitest, fail on it outside vitest, log a
 *     real appId;
 *  2. the plugin's build/serve gating (mirrors the SW-manifest gating
 *     above);
 *  3. the invariant that matters — a build whose environment is CLEAN of
 *     the fixture bakes the `.env` value, never `gritos-app-v1` ("the
 *     fixture value never ships"); and
 *  4. the contamination mechanism itself — an environment that exports
 *     the fixture really does bake it, which is what the guard's
 *     fingerprint detection keys on.
 */
describe('baked appId guard (issue #325)', () => {
  it('decides skip for a missing appId (undefined)', () => {
    // #90 makes a missing appId a runtime failure (MissingAppIdError), so
    // the guard only notes absence at build time and stays warning-only —
    // CI builds with no .env must remain green.
    expect(bakedAppIdDecision(undefined, false)).toBe('skip')
    expect(bakedAppIdDecision(undefined, true)).toBe('skip')
  })

  it('decides skip for blank appIds — empty and whitespace-only', () => {
    // Blank is as good as missing: there is no namespace to discover on,
    // and absence is the runtime's problem to report (issue #90).
    expect(bakedAppIdDecision('', false)).toBe('skip')
    expect(bakedAppIdDecision('   ', true)).toBe('skip')
  })

  it('decides warn for the fixture appId under vitest', () => {
    // Vitest's in-memory builds bake the fixture via test.env by design —
    // failing them would break the suite. Warning only.
    expect(bakedAppIdDecision(VITEST_APP_ID_FIXTURE, true)).toBe('warn')
  })

  it('decides fail for the fixture appId outside vitest', () => {
    // The #325 contamination fingerprint: a real build must never ship
    // the fixture, so the guard hard-fails the build. The annotation pins
    // the four-outcome union the guard's switch is written against.
    const decision: BakedAppIdDecision = bakedAppIdDecision(VITEST_APP_ID_FIXTURE, false)
    expect(decision).toBe('fail')
  })

  it('decides log for a real appId, whatever the vitest flag is', () => {
    // A real appId (the .env.example value) is recorded for swarm
    // forensics; under vitest or not makes no difference for it.
    const real = 'bebf21e4-20ea-4626-9e88-f450626b6b8e/gritos-dev'
    expect(bakedAppIdDecision(real, false)).toBe('log')
    expect(bakedAppIdDecision(real, true)).toBe('log')
  })

  it('applies the guard to builds only (mirrors the SW-manifest gating)', async () => {
    const prod = await resolveConfig({ ...config, configFile: false }, 'build', 'production')
    expect(collectPluginNames(prod.plugins), 'builds must load the appId guard').toContain(
      'gritos-app-id-guard',
    )
    const serve = await resolveConfig({ ...config, configFile: false }, 'serve', 'development')
    expect(
      collectPluginNames(serve.plugins),
      'the dev server must not load the appId guard (it resolves env per request and never bakes anything)',
    ).not.toContain('gritos-app-id-guard')
  })

  /**
   * A quiet in-memory production build (NODE_ENV pinned exactly like the
   * blocks above) whose `process.env.VITE_TRYSTERO_APP_ID` is forced to
   * `appId` for the duration — `undefined` deletes the variable, leaving
   * `.env` (if present) as the only source. Both env pins are restored in
   * finally. Returns the JS chunks. Vite's env resolution gives
   * `process.env` the highest priority, so this one lever decides what
   * the bundle bakes — the exact mechanism issue #325 tripped.
   */
  async function buildJsWithAppIdEnv(appId: string | undefined): Promise<string> {
    const previousNodeEnv = nodeProcess?.env.NODE_ENV
    const previousAppId = nodeProcess?.env.VITE_TRYSTERO_APP_ID
    if (nodeProcess != null) {
      nodeProcess.env.NODE_ENV = 'production'
      if (appId === undefined) delete nodeProcess.env.VITE_TRYSTERO_APP_ID
      else nodeProcess.env.VITE_TRYSTERO_APP_ID = appId
    }
    try {
      const result = await build({
        ...config,
        configFile: false,
        mode: 'production',
        logLevel: 'silent',
        build: { ...config.build, write: false },
      })
      return emittedJs(result)
    } finally {
      if (nodeProcess != null) {
        nodeProcess.env.NODE_ENV = previousNodeEnv
        if (previousAppId === undefined) delete nodeProcess.env.VITE_TRYSTERO_APP_ID
        else nodeProcess.env.VITE_TRYSTERO_APP_ID = previousAppId
      }
    }
  }

  it('bakes the .env value — never the fixture — from a clean environment (issue #325)', async () => {
    // The invariant that matters: the fixture value never ships. The
    // environment must be scrubbed for this build, because vitest itself
    // exports the fixture into this worker's process.env (via test.env)
    // and Vite gives process.env the highest priority — the suite's
    // un-scrubbed builds legitimately bake it (the guard's warn path).
    // With the variable deleted, .env is the only source left.
    const js = await buildJsWithAppIdEnv(undefined)
    expect(
      js,
      'the vitest fixture appId must never be baked by a build whose environment does not export it',
    ).not.toContain(VITEST_APP_ID_FIXTURE)
    // Sanity: the chunks are the real app code, not an empty shell.
    expect(js).toContain("You're the first one here — share the room name so people can join.")
    // When the checkout is configured (.env present, plain KEY=value as in
    // .env.example), the baked value must be exactly the configured one.
    // Fresh checkouts without configuration bake nothing — the guard's
    // skip-branch warning covers them — so that half is skipped here.
    // Bytes + TextDecoder (the file's minimal node typings only pair an
    // encoding argument with a string path — see the styles.css read above).
    const dotEnv = await readFile(new URL('../.env', import.meta.url)).catch(() => null)
    const configured =
      dotEnv === null
        ? undefined
        : new TextDecoder()
            .decode(dotEnv)
            .match(/^VITE_TRYSTERO_APP_ID=(.+)$/m)?.[1]
            ?.trim()
    if (configured != null) {
      expect(js, 'a clean environment bakes the configured .env value').toContain(configured)
    }
  }, 120_000)

  it('bakes the fixture when the environment exports it — the #325 contamination mechanism', async () => {
    // Mirror of the clean-environment test above: force the fixture into
    // process.env (what vitest's test.env export does to a shell that then
    // runs `vite build`) and the bundle must carry it. This pins the exact
    // mechanism of #325 — process.env wins over .env — that the guard's
    // fixture-fingerprint detection keys on. Under vitest the build still
    // proceeds (the guard's warn path); the point here is what gets baked,
    // not the warning.
    const js = await buildJsWithAppIdEnv(VITEST_APP_ID_FIXTURE)
    expect(js, 'the contamination fingerprint must be visible in the emitted chunks').toContain(
      VITEST_APP_ID_FIXTURE,
    )
  }, 120_000)
})

/**
 * Issue #384 — the bottom-left build stamp's baked facts. Task 1 put the
 * `resolveBuildInfo` shell + the `__GRITOS_BUILD_INFO__` define into
 * vite.config.ts; this block pins the contract:
 *
 *  1. the pure describe grammar (parseBuildInfo) — the deploy workflow
 *     checks out the newest vX.Y.Z tag, so `git describe --tags` on that
 *     checkout IS the deployed version; commits past the nearest tag strip
 *     the distance chunk (the commit field already carries the exact sha);
 *     a `-dirty` suffix survives (an uncommitted tree says so); a bare sha
 *     (`--always`'s no-tag fallback) yields a null version — a sha is not
 *     a version; and
 *  2. the plumbing — the exported config bakes a `__GRITOS_BUILD_INFO__`
 *     define whose value is the JSON of exactly that shape (read at
 *     runtime by src/lib/buildInfo.ts through a `typeof` guard).
 */
describe('build stamp bake (issue #384)', () => {
  it('parses a tagged clean checkout — the deploy workflow’s exact shape', () => {
    // What the Pages deploy builds: `ref: <newest v tag>`, clean tree.
    expect(parseBuildInfo('v1.1.6\n', 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7\n')).toEqual({
      version: 'v1.1.6',
      commit: 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7',
    })
  })

  it('strips the describe distance — the commit field carries the exact sha', () => {
    // Commits past the nearest tag: the version stays the tag (v1.1.0);
    // `-42-g91e09ad` would duplicate the commit the stamp shows beside it.
    expect(parseBuildInfo('v1.1.0-42-g91e09ad\n', '91e09adf6e568b1d41e9256c25e69657543432cb\n')).toEqual(
      { version: 'v1.1.0', commit: '91e09adf6e568b1d41e9256c25e69657543432cb' },
    )
  })

  it('keeps the honest -dirty suffix on a tagged dirty tree', () => {
    expect(parseBuildInfo('v1.1.6-dirty\n', 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7')).toEqual({
      version: 'v1.1.6-dirty',
      commit: 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7',
    })
    expect(parseBuildInfo('v1.1.0-3-g91e09ad-dirty\n', '91e09adf6e568b1d41e9256c25e69657543432cb')).toEqual(
      { version: 'v1.1.0-dirty', commit: '91e09adf6e568b1d41e9256c25e69657543432cb' },
    )
  })

  it('yields a null version for the bare-sha no-tag fallback', () => {
    // `--always` with no v* tag at or above HEAD describes HEAD as an
    // abbreviation — a sha is not a version, so only the commit ships.
    expect(parseBuildInfo('91e09ad\n', '91e09adf6e568b1d41e9256c25e69657543432cb\n')).toEqual({
      version: null,
      commit: '91e09adf6e568b1d41e9256c25e69657543432cb',
    })
    expect(parseBuildInfo('91e09ad-dirty', '91e09adf6e568b1d41e9256c25e69657543432cb')).toEqual({
      version: null,
      commit: '91e09adf6e568b1d41e9256c25e69657543432cb',
    })
  })

  it('tolerates blank git output — an undeterminable fact is null, never a guess', () => {
    expect(parseBuildInfo('v1.1.6', '')).toEqual({ version: 'v1.1.6', commit: null })
    expect(parseBuildInfo('   \n', '   \n')).toEqual({ version: null, commit: null })
  })

  // Issue #413 — package.json precedence: the release pipeline bumps
  // package.json on develop BEFORE cutting the tag on main's release-merge
  // commit, so a build from develop describes against a stale nearest tag
  // (the reported bug: the stamp said v1.1.0 while the release was v1.1.6).
  it('package.json ahead of the nearest tag wins — the develop-build shape', () => {
    expect(
      parseBuildInfo('v1.1.0-123-gdbef5cb\n', 'dbef5cb0000000000000000000000000000000000\n', '1.1.6'),
    ).toEqual({ version: 'v1.1.6', commit: 'dbef5cb0000000000000000000000000000000000' })
    // The dirty marker survives the switch: an uncommitted tree says so.
    expect(parseBuildInfo('v1.1.0-2-g91e09ad-dirty', '91e09adf6e568b1d41e9256c25e69657543432cb', '1.1.6')).toEqual({
      version: 'v1.1.6-dirty',
      commit: '91e09adf6e568b1d41e9256c25e69657543432cb',
    })
  })

  it('an equal package version keeps the tag — the tagged release checkout', () => {
    // The Pages deploy's exact shape: tag == package.json → the tag stands.
    expect(parseBuildInfo('v1.1.6\n', 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7\n', '1.1.6')).toEqual({
      version: 'v1.1.6',
      commit: 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7',
    })
  })

  it('a package version behind the tag keeps the tag — no stale downgrades', () => {
    // A checkout built from main where package.json has not caught up.
    expect(parseBuildInfo('v1.1.6\n', 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7\n', '1.1.5')).toEqual({
      version: 'v1.1.6',
      commit: 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7',
    })
  })

  it('package.json takes over when describe yields no version', () => {
    // The bare-sha `--always` fallback (shallow CI checkouts without tags):
    // a sha is not a version, so the built tree's package.json names it.
    expect(parseBuildInfo('91e09ad\n', '91e09adf6e568b1d41e9256c25e69657543432cb\n', '1.1.6')).toEqual({
      version: 'v1.1.6',
      commit: '91e09adf6e568b1d41e9256c25e69657543432cb',
    })
    // Blank describe with a readable package: same takeover.
    expect(parseBuildInfo('   \n', '', '1.1.6')).toEqual({ version: 'v1.1.6', commit: null })
    // And without a package version the old null-version honesty holds.
    expect(parseBuildInfo('91e09ad\n', '91e09adf6e568b1d41e9256c25e69657543432cb\n', null)).toEqual({
      version: null,
      commit: '91e09adf6e568b1d41e9256c25e69657543432cb',
    })
  })

  it('a malformed package version keeps the tag grammar', () => {
    expect(parseBuildInfo('v1.1.6\n', 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7\n', 'not-semver')).toEqual({
      version: 'v1.1.6',
      commit: 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7',
    })
  })

  it('stampedVersion compares semver numerically, not lexically', () => {
    expect(stampedVersion('1.1.10', 'v1.1.9')).toBe('v1.1.10')
    expect(stampedVersion('1.2.0', 'v1.1.9')).toBe('v1.2.0')
    expect(stampedVersion('1.1.2', 'v1.1.10')).toBe('v1.1.10')
    // Equality keeps the tag text (no `-dirty` invented on clean trees).
    expect(stampedVersion('1.1.9', 'v1.1.9')).toBe('v1.1.9')
    expect(stampedVersion('1.1.9', 'v1.1.9-dirty')).toBe('v1.1.9-dirty')
  })

  it('bakes a __GRITOS_BUILD_INFO__ define of exactly the BuildInfo shape', () => {
    // The runtime reader (src/lib/buildInfo.ts) keys on this define; this
    // test runs inside the repo checkout, where git is available by
    // construction (the suite imports this very config from the tree), so
    // both facts must be determinable here — nulls would mean the git
    // plumbing broke.
    const baked = config.define?.['__GRITOS_BUILD_INFO__']
    expect(baked, 'the stamp define must exist on the exported config').toBeTypeOf('string')
    const info = JSON.parse(baked as string) as BuildInfo
    expect(info.version, 'git describe must yield a version in the repo checkout').toMatch(/^v\d/)
    expect(info.commit, 'git rev-parse must yield the full sha in the repo checkout').toMatch(
      /^[0-9a-f]{40}$/,
    )
  })
})

/**
 * Issue #392 (task 2) — the jsqr lazy-load pin. Task 1 put the ~250 KB QR
 * decoder behind the app's ONE dynamic import (`lib/qrScan.ts`, the single
 * CSP allow-list entry above), so BarcodeDetector browsers never download
 * it and everyone else code-splits it into its own chunk. A static import
 * anywhere would silently undo both properties: the decoder would ride the
 * initial bundle again and the CSP audit's reviewed exception would no
 * longer describe reality. Source-level scan (the same mold as the CSP
 * audit above): no file in src/ may reference the `jsqr` module specifier
 * except qrScan's single dynamic `import('jsqr')`.
 */
describe('jsqr lazy-load pin (issue #392, task 2)', () => {
  /** All src/ source files, walked once, with their read contents. */
  async function readSourceTree(): Promise<Map<string, string>> {
    const srcPath = decodeURIComponent(new URL('../src/', import.meta.url).pathname).replace(
      /\/$/,
      '',
    )
    const files = (await readdir(srcPath, { recursive: true, withFileTypes: true })).filter(
      (entry) => entry.isFile() && /\.(ts|tsx|css)$/.test(entry.name),
    )
    expect(files.length, 'the scan must have walked the real source tree').toBeGreaterThan(20)
    const sources = new Map<string, string>()
    for (const entry of files) {
      const parent = entry.parentPath.slice(srcPath.length + 1)
      const relative = parent === '' ? entry.name : `${parent}/${entry.name}`
      sources.set(relative, await readFile(`${srcPath}/${relative}`, 'utf8'))
    }
    return sources
  }

  it('keeps the CSP dynamic-import allow-list reviewed-entry-only (issue #392 + #437)', () => {
    expect(
      dynamicImportAllowlist.size,
      'a new entry needs its own CSP review (see the docblock above)',
    ).toBe(2)
    expect(dynamicImportAllowlist.has('lib/qrScan.ts')).toBe(true)
    // Issue #437 — the feature-engine lazy loader joins with its own review.
    expect(dynamicImportAllowlist.has('lib/p2p/featureEngines.ts')).toBe(true)
  })

  it('references the jsqr module ONLY through the one dynamic import in lib/qrScan.ts', async () => {
    const sources = await readSourceTree()
    // A STATIC module import in any form — `from 'jsqr'` (named/re-export)
    // or a side-effect `import 'jsqr'` — would pull the decoder into the
    // importing chunk at build time.
    const staticImport = /\bfrom\s+['"]jsqr['"]|\bimport\s+['"]jsqr['"]/
    // A dynamic import call anywhere: the paren form qrScan's loader uses
    // (its `typeof import('jsqr')` type reading matches too, and lives in
    // the same file — data strings like the license catalog's
    // `name: 'jsqr'` never match either shape).
    const dynamicForm = /import\s*\(\s*['"]jsqr['"]\s*\)/
    const staticHits: string[] = []
    const dynamicFiles: string[] = []
    for (const [relative, source] of sources) {
      if (staticImport.test(source)) staticHits.push(relative)
      if (dynamicForm.test(source)) dynamicFiles.push(relative)
    }
    expect(
      staticHits,
      'jsqr must never be statically imported (the lazy chunk would ride the bundle)',
    ).toEqual([])
    expect(
      dynamicFiles,
      'the dynamic jsqr load path stays in exactly one file (issue #392, task 1)',
    ).toEqual(['lib/qrScan.ts'])
    // And qrScan carries exactly ONE runtime dynamic import — the cached
    // lazy loader, not per-call re-imports. (The `typeof import('jsqr')`
    // type annotation quotes the specifier too, but it is erased at compile
    // time and loads nothing; the awaited call is what ships.)
    const qrScan = sources.get('lib/qrScan.ts') ?? ''
    expect(
      [...qrScan.matchAll(/\bawait\s+import\s*\(\s*['"]jsqr['"]\s*\)/g)],
      'the runtime lazy load stays a single call site',
    ).toHaveLength(1)
  })
})
