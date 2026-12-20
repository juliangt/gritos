#!/usr/bin/env node
/**
 * Issue #437 — the SDK bundle gate (`npm run check:sdk-bundles`).
 *
 * FAILS the SDK build on regression. Runs at the tail of `build:sdk` and
 * verifies, over the ACTUAL dist artifacts:
 *
 * 1. BUDGETS — every budget is real gzipped bytes measured by this script
 *    (no estimates):
 *    - `@gritos/core` BASE entry: the transitive STATIC graph of
 *      `dist/index.js` (what a consumer importing only the package root
 *      downloads: the entry plus every chunk it statically imports; the
 *      lazy feature-engine chunks pulled by dynamic import() are excluded
 *      from the graph BY the same mechanism the runtime uses).
 *    - `@gritos/widget` IIFE: the single self-contained embed file.
 * 2. GRAPH ANALYSIS — via the emitted sourcemaps' `sources`:
 *    - the core base graph carries NONE of the feature engines
 *      (p2p/{board,call,fileTransfer,dmTransport}), the manual-DM engine,
 *      the capability modules (client/modules/*), any React code or the
 *      widget/react entries — the acceptance criterion "base excludes
 *      React/UI/optional modules", proven over artifacts, not source;
 *    - the widget IIFE DOES inline the engines (it must run standalone);
 *    - the base entry exports the public factory (positive sanity).
 * 3. SRI — the widget's `widget.sri` manifest is verified line-by-line:
 *    every listed file's actual SHA-384 must match the recorded hash and
 *    the IIFE bundle must be listed (nothing embeddable ships unhashed).
 * 4. RESOLUTION — `@gritos/core`, each capability subpath, `@gritos/widget`
 *    and `@gritos/react` are imported THROUGH THE PACKAGE EXPORTS MAPS in
 *    Node ESM (the workspace symlinks) and their public named exports are
 *    asserted. The bundler-environment resolution proof lives in
 *    tests/sdkPackageResolution.test.ts (real esbuild bundling through the
 *    same maps).
 *
 * Budget sizing: the budget is the measured size rounded UP to a stable
 * figure plus deliberate headroom (~20%) for minor engine churn; a change
 * that pushes past it must consciously re-set the budget in this file (the
 * PR documents the new measurement). Re-run with `--measure` to print the
 * table without enforcing (for re-sizing sessions only — CI/gate runs
 * enforce).
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..')
const MEASURE_ONLY = process.argv.includes('--measure')

/**
 * Budgets in gzipped BYTES. Measured values are recorded beside each budget
 * so the headroom is explicit; measured on the #437 branch, Node 26 /
 * vite 8.4.2 (rolldown), default minifiers.
 */
const BUDGETS = {
  coreBase: {
    budget: 55_000,
    measured: 45_611, // #437 record: index 7.0 + roomManager 31.2 + signalChannel 7.5 + engineAbort 0.2 gzip
  },
  widgetIife: {
    budget: 115_000,
    measured: 94_880, // #437 record: the self-contained IIFE (engines inlined)
  },
  reactEntry: {
    budget: 3_000,
    measured: 2_283, // #439 record: dist/react.js gzip — provider + 4 core hooks + <GritosChat> (the shared hook chunk rides alongside)
  },
}

const failures = []
const noteFailure = (message) => failures.push(message)

function gzipSize(file) {
  return gzipSync(readFileSync(file)).length
}

/**
 * The transitive STATIC import graph of `entry` inside a rolldown ESM
 * output: every `from "./x.js"` / `import "./x.js"` specifier, with the
 * DYNAMIC imports (`import("./x.js")`) excluded — the exclusion is the
 * whole point (lazy engine chunks stay out of the base graph exactly the
 * way the runtime loads them).
 */
function staticGraph(distDir, entry) {
  const seen = new Set()
  const queue = [entry]
  while (queue.length > 0) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    const source = readFileSync(file, 'utf8')
    const dynamic = new Set()
    for (const match of source.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) {
      dynamic.add(match[1])
    }
    for (const match of source.matchAll(/(?:from|import)\s*["'](\.[^"']+)["']/g)) {
      const specifier = match[1]
      if (dynamic.has(specifier)) continue
      const target = resolve(dirname(file), specifier)
      if (!existsSync(target)) {
        noteFailure(`${relative(distDir, file)} imports missing chunk ${specifier}`)
        continue
      }
      if (statSync(target).isFile()) queue.push(target)
    }
  }
  return [...seen]
}

/** The original source files a set of chunks was built from (sourcemaps). */
function graphSources(distDir, files) {
  const sources = new Set()
  for (const file of files) {
    const mapPath = `${file}.map`
    if (!existsSync(mapPath)) continue
    const map = JSON.parse(readFileSync(mapPath, 'utf8'))
    for (const source of map.sources ?? []) {
      sources.add(resolve(dirname(mapPath), source))
    }
  }
  return sources
}

// ---------------------------------------------------------------------------
// 1+2. @gritos/core — base-entry budget and exclusion analysis
// ---------------------------------------------------------------------------
const coreDist = join(ROOT, 'packages', 'core', 'dist')
const coreIndex = join(coreDist, 'index.js')
if (!existsSync(coreIndex)) {
  noteFailure('packages/core/dist/index.js is missing — run the SDK build first')
} else {
  const baseFiles = staticGraph(coreDist, coreIndex)
  const baseGzip = baseFiles.reduce((sum, file) => sum + gzipSize(file), 0)
  BUDGETS.coreBase.measured = baseGzip
  console.log(
    `@gritos/core base entry: ${baseGzip} bytes gzip across ${baseFiles.length} file(s) (budget ${BUDGETS.coreBase.budget})`,
  )
  if (!MEASURE_ONLY && baseGzip > BUDGETS.coreBase.budget) {
    noteFailure(
      `@gritos/core base entry is ${baseGzip} gzip bytes, over the ${BUDGETS.coreBase.budget} budget — if the growth is deliberate, re-measure and re-set the budget in scripts/check-sdk-bundles.mjs (and document it)`,
    )
  }

  // Positive sanity: the entry exports the public factory.
  if (!/createGritosClient/.test(readFileSync(coreIndex, 'utf8'))) {
    noteFailure('packages/core/dist/index.js does not export createGritosClient')
  }

  // Subpath entries exist (the exports map points at them).
  for (const subpath of ['dm.js', 'files.js', 'board.js', 'calls.js', 'data.js']) {
    if (!existsSync(join(coreDist, subpath))) {
      noteFailure(`packages/core/dist/${subpath} is missing (the exports map points at it)`)
    }
  }

  // Exclusion analysis over the base graph's sources.
  const forbidden = [
    ['src/lib/p2p/board.ts', 'board engine'],
    ['src/lib/p2p/call.ts', 'call engine'],
    ['src/lib/p2p/fileTransfer.ts', 'file-transfer engine'],
    ['src/lib/p2p/dmTransport.ts', 'dm-transport engine'],
    ['src/lib/p2p/manualDmManager.ts', 'manual-DM engine'],
    ['src/lib/p2p/manualPeer.ts', 'manual-peer engine'],
    ['src/lib/client/modules/', 'capability module'],
    ['src/react/', 'react entry'],
    ['src/widget/', 'widget entry'],
  ]
  const baseSources = graphSources(coreDist, baseFiles)
  for (const [marker, label] of forbidden) {
    const hit = [...baseSources].find((source) => source.endsWith(marker) || source.includes(marker))
    if (hit !== undefined) {
      noteFailure(`the core BASE bundle statically carries ${label}: ${hit}`)
    }
  }
  const hasReact = [...baseSources].some((source) => /node_modules[\\/]react[\\/]/.test(source))
  if (hasReact) noteFailure('the core BASE bundle statically carries react')
}

// ---------------------------------------------------------------------------
// 3. @gritos/widget — IIFE budget + SRI verification
// ---------------------------------------------------------------------------
const widgetDist = join(ROOT, 'packages', 'widget', 'dist')
const widgetIife = join(widgetDist, 'widget.iife.js')
if (!existsSync(widgetIife)) {
  noteFailure('packages/widget/dist/widget.iife.js is missing — run the SDK build first')
} else {
  const iifeGzip = gzipSize(widgetIife)
  BUDGETS.widgetIife.measured = iifeGzip
  console.log(
    `@gritos/widget IIFE: ${iifeGzip} bytes gzip (budget ${BUDGETS.widgetIife.budget})`,
  )
  if (!MEASURE_ONLY && iifeGzip > BUDGETS.widgetIife.budget) {
    noteFailure(`@gritos/widget IIFE is ${iifeGzip} gzip bytes, over the ${BUDGETS.widgetIife.budget} budget`)
  }

  // The IIFE must be self-contained: the engines are IN the map sources.
  const iifeSources = graphSources(widgetDist, [widgetIife])
  for (const engine of ['src/lib/p2p/board.ts', 'src/lib/p2p/call.ts', 'src/lib/p2p/fileTransfer.ts']) {
    if (![...iifeSources].some((source) => source.endsWith(engine))) {
      noteFailure(`the widget IIFE is not self-contained: ${engine} is missing from it`)
    }
  }

  // SRI manifest: exists, lists the embeddable files, hashes all MATCH.
  const sriPath = join(widgetDist, 'widget.sri')
  if (!existsSync(sriPath)) {
    noteFailure('packages/widget/dist/widget.sri is missing — the SRI manifest must ship with the bundle')
  } else {
    const lines = readFileSync(sriPath, 'utf8').split('\n').filter((line) => line.trim() !== '')
    if (lines.length === 0) noteFailure('packages/widget/dist/widget.sri is empty')
    const listed = new Set()
    for (const line of lines) {
      const match = /^(sha384-[A-Za-z0-9+/=]+)\s+(\S+)$/.exec(line)
      if (match === null) {
        noteFailure(`widget.sri line is not <sha384-integrity>  <filename>: ${line}`)
        continue
      }
      const [, integrity, fileName] = match
      listed.add(fileName)
      const hashed = join(widgetDist, fileName)
      if (!existsSync(hashed)) {
        noteFailure(`widget.sri lists ${fileName} which is not in dist`)
        continue
      }
      const actual = `sha384-${createHash('sha384').update(readFileSync(hashed)).digest('base64')}`
      if (actual !== integrity) {
        noteFailure(`widget.sri hash mismatch for ${fileName}: manifest ${integrity}, actual ${actual}`)
      }
    }
    if (!listed.has('widget.iife.js')) {
      noteFailure('widget.sri does not cover widget.iife.js — the <script> embed must be hashed')
    }
  }
}

// ---------------------------------------------------------------------------
// 4. @gritos/react — budget + externals kept external
// ---------------------------------------------------------------------------
const reactDist = join(ROOT, 'packages', 'react', 'dist')
const reactEntry = join(reactDist, 'react.js')
if (!existsSync(reactEntry)) {
  noteFailure('packages/react/dist/react.js is missing — run the SDK build first')
} else {
  const reactSource = readFileSync(reactEntry, 'utf8')
  if (!/from\s*["']react["']/.test(reactSource)) {
    noteFailure('@gritos/react bundles react instead of importing it as a peer')
  }
  if (!/["@']@gritos\/core["']/.test(reactSource)) {
    noteFailure('@gritos/react bundles the client instead of importing @gritos/core')
  }
  const reactGzip = gzipSize(reactEntry)
  BUDGETS.reactEntry.measured = reactGzip
  console.log(
    `@gritos/react entry: ${reactGzip} bytes gzip (budget ${BUDGETS.reactEntry.budget})`,
  )
  if (!MEASURE_ONLY && reactGzip > BUDGETS.reactEntry.budget) {
    noteFailure(
      `@gritos/react entry is ${reactGzip} gzip bytes, over the ${BUDGETS.reactEntry.budget} budget — if the growth is deliberate, re-measure and re-set the budget in scripts/check-sdk-bundles.mjs (and document it)`,
    )
  }

  // The companion subpaths (#439): the exports map points at dist/data.js
  // and dist/dm.js — both must keep react (peer) and @gritos/core
  // (dependency, module identity of the shared attachment) as IMPORTS,
  // never inlined copies.
  for (const subpath of ['data.js', 'dm.js']) {
    const file = join(reactDist, subpath)
    if (!existsSync(file)) {
      noteFailure(`packages/react/dist/${subpath} is missing (the exports map points at it)`)
      continue
    }
    const source = readFileSync(file, 'utf8')
    if (!/from\s*["']react["']/.test(source)) {
      noteFailure(`@gritos/react/${subpath.replace('.js', '')} bundles react instead of importing it as a peer`)
    }
    if (!/["@']@gritos\/core(\/(data|dm))?["']/.test(source)) {
      noteFailure(`@gritos/react/${subpath.replace('.js', '')} bundles the client instead of importing @gritos/core`)
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Node resolution through the exports maps
// ---------------------------------------------------------------------------
async function checkResolution() {
  const core = await import('@gritos/core')
  if (typeof core.createGritosClient !== 'function') {
    noteFailure("@gritos/core does not export createGritosClient (function)")
  }
  const subpaths = [
    ['@gritos/core/dm', 'withDirectMessages'],
    ['@gritos/core/files', 'withFileTransfer'],
    ['@gritos/core/board', 'withBoard'],
    ['@gritos/core/calls', 'withCalls'],
    ['@gritos/core/data', 'withData'],
  ]
  for (const [specifier, symbol] of subpaths) {
    const mod = await import(specifier)
    if (typeof mod[symbol] !== 'function') {
      noteFailure(`${specifier} does not export ${symbol} (function)`)
    }
  }
  const widget = await import('@gritos/widget')
  if (typeof widget.mountGritosWidget !== 'function') {
    noteFailure('@gritos/widget does not export mountGritosWidget (function)')
  }
  const react = await import('@gritos/react')
  if (typeof react.useGritosClient !== 'function') {
    noteFailure('@gritos/react does not export useGritosClient (function)')
  }
}

try {
  await checkResolution()
  console.log('exports-map resolution (Node ESM): all six specifiers import cleanly')
} catch (error) {
  noteFailure(`Node resolution through the exports maps failed: ${error?.message ?? error}`)
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
console.log('')
if (failures.length > 0) {
  console.error(`check-sdk-bundles FAILED (${failures.length}):`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log('check-sdk-bundles: all budgets, graph analyses, SRI and resolution checks pass')
