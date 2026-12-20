/**
 * Ambient declarations for the Node built-ins the build pipeline and its
 * tests need. The project ships no Node types (`types: []` in both
 * tsconfigs) and deliberately avoids adding @types/node, so exactly the
 * narrow surface used by gritosSwManifest() in vite.config.ts and by
 * tests/buildOutput.test.ts is declared here:
 *
 *   - node:fs/promises — reading public/sw.js (as text, for the build-time
 *     placeholder rewrite) and the static public assets (as bytes, for the
 *     cache-version digest), plus the dist/ assertions (bytes + a recursive
 *     readdir);
 *   - node:crypto — the sha256 content digest behind the cache version;
 *   - node:child_process — the two `git` invocations behind the build
 *     stamp's baked version + commit (issue #384, resolveBuildInfo);
 *   - node:fs — the synchronous package.json read behind the stamp's
 *     package-version precedence (issue #413, readPackageJsonVersion);
 *     widened with the transient-file helpers the SDK consumer type-check
 *     needs (issue #441: mkdtemp/write/rm/mkdir for the scratch workspace
 *     tsc compiles from); widened with the directory listing the sdk-pages
 *     store tests walk (issue #468);
 *   - node:path — the source-tree resolution behind the SDK package builds
 *     (issue #437, the per-package vite configs);
 *   - node:crypto widens to sha384/base64 — the widget SRI manifest's
 *     integrity hashes (issue #437, the widget vite config);
 *   - node:os + node:url + spawnSync — the sdk-pages store tests resolve
 *     the repo root and drive the store scripts as child processes against
 *     temp bare-repo fixtures (issue #468).
 *
 * This file is included by BOTH tsconfigs on purpose: the app project
 * typechecks vite.config.ts too (tests/buildOutput.test.ts imports it), so
 * the declarations must be visible to both programs, not only to the node
 * one. Module augmentation inside a .ts file would not work: the module
 * names do not even resolve without @types/node.
 */

declare module 'node:fs/promises' {
  export function readFile(path: URL | string): Promise<Uint8Array>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function readdir(
    path: URL | string,
    options: { recursive: true; withFileTypes: true },
  ): Promise<{ name: string; parentPath: string; isFile(): boolean }[]>
}

declare module 'node:crypto' {
  interface Hash {
    update(data: string | Uint8Array): Hash
    digest(encoding: 'hex' | 'base64'): string
  }
  export function createHash(algorithm: 'sha256' | 'sha384'): Hash
  /**
   * Issue #439 — the jsdom suites' WebCrypto bridge (jsdom's window.crypto
   * carries no `subtle`; the react adapter's joins drive the real keypair
   * paths). Narrowly typed as the DOM `Crypto` the suites install.
   */
  export const webcrypto: Crypto
}

declare module 'node:path' {
  export function resolve(...segments: string[]): string
  export function join(...segments: string[]): string
}

declare module 'node:child_process' {
  export function execFileSync(
    file: string,
    args: string[],
    options?: {
      encoding: 'utf8'
      /** Issue #441 — the SDK consumer type-check runs tsc from the repo root. */
      cwd?: string
      timeout?: number
      stdio?: readonly ('ignore' | 'pipe' | 'inherit')[]
    },
  ): string
  /** Issue #468 — the store tests read the exit status/stdout/stderr of a script run. */
  export function spawnSync(
    file: string,
    args: string[],
    options: { encoding: 'utf8'; cwd?: string },
  ): { status: number | null; stdout: string; stderr: string }
}

declare module 'node:fs' {
  export function readFileSync(path: URL | string, encoding: 'utf8'): string
  export function existsSync(path: URL | string): boolean
  /** Issue #441 — the SDK consumer type-check's transient workspace. */
  export function mkdirSync(path: string, options?: { recursive?: boolean }): string | undefined
  export function mkdtempSync(prefix: string): string
  export function writeFileSync(path: string, data: string): void
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
  /** Issue #468 — the store tests' version-folder assertions. */
  export function readdirSync(path: string): string[]
}

declare module 'node:os' {
  /** Issue #468 — the store tests' temp workspace root. */
  export function tmpdir(): string
}

declare module 'node:url' {
  /** Issue #468 — the store tests resolve the repo root from import.meta.url. */
  export function fileURLToPath(url: URL | string): string
}

/** Node 20.11+ `import.meta.dirname`, used by the SDK package vite configs. */
interface ImportMeta {
  readonly dirname: string
}
