import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import sdkDoc from '../docs/sdk.md?raw'
import zeroTrace from '../docs/zero-trace.md?raw'
import { WIDGET_ATTRIBUTES, WIDGET_FEATURES } from '../src/widget/attributes'

/**
 * Drift guard for issue #441 (docs/sdk.md — the SDK quickstart, recipes
 * index and API reference). The doc's value is ALIGNMENT: its API tables
 * claim to describe the real surface, so this suite pins the written
 * claims against the source from both ends:
 *
 *  1. the API-reference vocabulary (client methods, event names, widget
 *     attributes/features, structured error codes, capability and hook
 *     names) is extracted from the SOURCE files and every entry must
 *     appear in the doc — a renamed method or event breaks the doc loudly;
 *  2. every repo artifact the doc cites (enforcing test suites, recipe
 *     directories, companion documents) must EXIST on disk;
 *  3. the positioning and honesty sections exist with their load-bearing
 *     claims (the two audiences' value lines, the not-legal-advice
 *     disclaimer, the zero-knowledge vocabulary pointer, the security and
 *     zero-trace cross-links), and the quickstart snippets carry the SRI
 *     embed contract sdk-security.md §4 defines.
 */

const REPO_ROOT = new URL('..', import.meta.url).pathname

function repoFile(relative: string): string {
  return readFileSync(REPO_ROOT + relative, 'utf8')
}

/** Extracts the keys of the `ClientEventMap` interface (event names). */
function clientEventNames(): string[] {
  const types = repoFile('src/lib/client/types.ts')
  const block = types.match(/export interface ClientEventMap \{([\s\S]*?)\n\}/)
  expect(block, 'ClientEventMap block found in types.ts').not.toBeNull()
  const names: string[] = []
  for (const match of (block?.[1] ?? '').matchAll(/^\s+(?:'([^']+)'|([A-Za-z][A-Za-z0-9]*)):/gm)) {
    const name = match[1] ?? match[2]
    if (name !== undefined) names.push(name)
  }
  return names
}

/** Extracts the method names of the `GritosClient` interface. */
function clientMethodNames(): string[] {
  const types = repoFile('src/lib/client/types.ts')
  const block = types.match(/export interface GritosClient \{([\s\S]*?)\n\}/)
  expect(block, 'GritosClient block found in types.ts').not.toBeNull()
  const names: string[] = []
  for (const match of (block?.[1] ?? '').matchAll(/^\s{2}([a-zA-Z]+)\(/gm)) {
    if (match[1] !== undefined) names.push(match[1])
  }
  return names
}

/** Extracts the `CoreErrorCode` union members from the contract. */
function coreErrorCodes(): string[] {
  const contract = repoFile('src/lib/core/contract.ts')
  const block = contract.match(/export type CoreErrorCode =([\s\S]*?)\n\n\/\*\*/)
  expect(block, 'CoreErrorCode union found in contract.ts').not.toBeNull()
  return [...(block?.[1] ?? '').matchAll(/\| '([a-z_]+)'/g)].map((match) => match[1] ?? '')
}

describe('docs/sdk.md: the API reference matches the source surface', () => {
  it('names every GritosClient method', () => {
    for (const method of clientMethodNames()) {
      expect(sdkDoc).toContain(method)
    }
  })

  it('lists every typed event name (the room slice AND the DM slice)', () => {
    const events = clientEventNames()
    expect(events.length).toBeGreaterThanOrEqual(27)
    for (const event of events) {
      expect(sdkDoc).toContain(`\`${event}\``)
    }
  })

  it('documents the widget vocabulary: every attribute and every feature token', () => {
    for (const attribute of WIDGET_ATTRIBUTES) {
      expect(sdkDoc).toContain(`\`${attribute}\``)
    }
    for (const feature of WIDGET_FEATURES) {
      expect(sdkDoc).toContain(feature)
    }
  })

  it('documents every structured CoreErrorCode', () => {
    for (const code of coreErrorCodes()) {
      expect(sdkDoc).toContain(`\`${code}\``)
    }
  })

  it('names the capability factories, the react hooks and the companion subpaths', () => {
    for (const name of [
      'withDirectMessages',
      'withFileTransfer',
      'withBoard',
      'withCalls',
      'withData',
      'GritosProvider',
      'useGritosClient',
      'useGritosRoom',
      'useGritosMessages',
      'useGritosPresence',
      'useGritosIdentity',
      'useGritosData',
      'useGritosDm',
      'GritosChat',
      'mountGritosWidget',
    ]) {
      expect(sdkDoc, name).toContain(name)
    }
  })
})

describe('docs/sdk.md: quickstarts carry the embed contracts', () => {
  it('the script embed shows SRI + crossorigin (the sdk-security.md §4 contract)', () => {
    expect(sdkDoc).toContain('integrity="sha384-')
    expect(sdkDoc).toContain('crossorigin="anonymous"')
    expect(sdkDoc).toContain('<gritos-chat')
    // The in-repo path is shown next to the post-publish one, without
    // overclaiming (the packages are not on npm yet).
    expect(sdkDoc).toContain('packages/widget/dist/widget.iife.js')
    expect(sdkDoc).toContain('not yet on npm')
  })

  it('all three quickstarts exist (widget, headless core, react hooks)', () => {
    expect(sdkDoc).toContain('createGritosClient')
    expect(sdkDoc).toContain("from '@gritos/core'")
    expect(sdkDoc).toContain("from '@gritos/react'")
    expect(sdkDoc).toContain('GritosProvider')
  })
})

describe('docs/sdk.md: honesty and cross-links', () => {
  it('carries the two-audience value positioning', () => {
    expect(sdkDoc).toContain('No backend to run, no API keys to manage, no per-monthly-active-user billing')
    expect(sdkDoc).toContain('privacy by design, zero stored data, zero message custody')
  })

  it('states the not-legal-advice boundary and the honest vocabulary pointer', () => {
    expect(sdkDoc).toContain('Nothing in these docs is legal advice')
    expect(sdkDoc).toContain('"Zero-knowledge" is not a blanket claim')
    expect(sdkDoc).toContain('public` rooms are plaintext by design')
  })

  it('links the companion documents, and they link back', () => {
    expect(sdkDoc).toContain('[sdk-security.md](sdk-security.md)')
    expect(sdkDoc).toContain('[zero-trace.md](zero-trace.md)')
    expect(existsSync(REPO_ROOT + 'docs/sdk-security.md')).toBe(true)
    // The embedder guide's security cross-link holds (issue #441 links it
    // for CSP/SRI/threat-model disclosures).
    expect(zeroTrace).toContain('[sdk-security.md](sdk-security.md)')
  })

  it('discloses what the ephemeral default does NOT promise', () => {
    expect(sdkDoc).toContain('What zero-trace does NOT claim')
    expect(sdkDoc).toContain('WebRTC exposes IP addresses to room peers')
  })
})

describe('docs/sdk.md: cited artifacts exist', () => {
  const CITED_TESTS = [
    'tests/sdkConsumerTypes.test.ts',
    'tests/sdkPackageResolution.test.ts',
    'tests/sdkRecipes.test.ts',
    'tests/widgetIifeBundle.test.ts',
    'tests/widgetPersistence.test.ts',
    'tests/widgetSecurityAudit.test.ts',
    'tests/widgetMarkdownSafety.test.ts',
    'tests/sdkSecurityDocs.test.ts',
    'tests/clientModuleBoundaries.test.ts',
  ]

  it('every cited enforcing test exists on disk', () => {
    for (const cited of CITED_TESTS) {
      expect(sdkDoc).toContain(`\`${cited}\``)
      expect(existsSync(REPO_ROOT + cited), cited).toBe(true)
    }
  })

  it('the six recipe directories cited in §7 exist', () => {
    for (const dir of [
      'class-discussion',
      'doc-annotations',
      'anonymous-dropbox',
      'support-line',
      'game-lobby',
      'p2p-trade-chat',
    ]) {
      expect(sdkDoc).toContain(`examples/sdk/${dir}/`)
      expect(existsSync(join(REPO_ROOT, 'examples/sdk', dir, 'README.md')), dir).toBe(true)
    }
  })

  it('the declarations pointed at as source of truth are the built entries', () => {
    for (const declaration of [
      'packages/core/dist/lib/client/index.d.ts',
      'packages/widget/dist/widget/index.d.ts',
      'packages/react/dist/react/index.d.ts',
    ]) {
      expect(sdkDoc).toContain(declaration)
    }
  })
})
