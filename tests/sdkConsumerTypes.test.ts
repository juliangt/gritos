import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Issue #441 — the consumer TypeScript compilation suite, the standing
 * follow-up to the #437 resolution smoke (`tests/sdkPackageResolution.test.ts`).
 *
 * Where that suite proves the exports maps RESOLVE, this one proves the
 * declarations are USABLE: a real `tsc` (the repo's own TypeScript) typechecks
 * realistic consumer files that import ONLY the package specifiers —
 * `@gritos/core` (+ every capability subpath), `@gritos/widget`,
 * `@gritos/react` (+ its data/dm companions) — against the BUILT
 * `packages/<pkg>/dist` trees through NodeNext resolution. The samples mirror
 * the quickstarts and API tables of docs/sdk.md §2 and §4–§6, so the
 * documented snippets cannot drift from the shipped `.d.ts` files without
 * failing this suite.
 *
 * The same file compile-checks the six integration recipes of
 * `examples/sdk/` (issue #441's "verify each recipe's core snippet"): each
 * recipe's app module is copied with its LOCAL dist imports rewritten to
 * the package specifiers (the post-publish spelling) and run through
 * `--checkJs` — a renamed method, a dropped option field or a renamed
 * attribute-adjacent API fails the suite exactly like a TS consumer would.
 * The recipes' HTML-side vocabulary (attributes, events, feature tokens) is
 * pinned separately by `tests/sdkRecipes.test.ts`.
 *
 * Skipping: on a fresh checkout there is no dist — like the #437 suite,
 * the build half skips with a pointer at `npm run build:sdk`; the always-on
 * test below still pins the samples' specifier coverage.
 */

const ROOT = join(import.meta.dirname, '..')
// Vitest workers run under Node, but the app tsconfig ships no Node types
// (`types: []`) — the one global field needed below is declared here
// instead of adding @types/node to the whole project (the buildOutput
// convention).
const nodeProcess = (
  globalThis as unknown as {
    process?: { execPath?: string }
  }
).process
const distOf = (pkg: string) => join(ROOT, 'packages', pkg, 'dist')
const sdkBuilt =
  existsSync(distOf('core')) && existsSync(distOf('widget')) && existsSync(distOf('react'))
const TSC_BIN = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')

/**
 * Runs the repo's tsc over the given files. Returns the raw output; throws
 * with the diagnostics included when the compile fails (the assertion then
 * surfaces the exact lines that drifted).
 */
function tsc(files: string[], extraArgs: string[] = []): string {
  const args = [
    '--ignoreConfig',
    '--noEmit',
    '--target', 'es2022',
    '--module', 'nodenext',
    '--moduleResolution', 'nodenext',
    '--lib', 'es2022,dom',
    '--skipLibCheck',
    ...extraArgs,
    ...files,
  ]
  try {
    return execFileSync(nodeProcess?.execPath ?? 'node', [TSC_BIN, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 120_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string }
    const output = [failure.stdout, failure.stderr, failure.message].filter(Boolean).join('\n')
    throw new Error(`tsc failed:\n${output}`)
  }
}

/** The temp workspace the consumer files compile from (inside node_modules
 * so the package specifiers resolve through the workspace symlinks, and so
 * ESLint never sees the transient files). Cleaned up in a finally block. */
function makeWorkspace(): string {
  const base = join(ROOT, 'node_modules', '.tmp')
  mkdirSync(base, { recursive: true })
  return mkdtempSync(join(base, 'sdk-consumer-'))
}

// ---------------------------------------------------------------------------
// The consumer samples (docs/sdk.md §2 quickstarts + the §4–§6 API tables)
// ---------------------------------------------------------------------------

/** docs/sdk.md §2.2 + §4.1–§4.2: the headless client, its config and its
 * typed events. */
const CORE_HEADLESS = `import { createGritosClient, CoreError } from '@gritos/core'
import type { ClientConfig, ClientEventMap, GritosClient, Message } from '@gritos/core'

const config: ClientConfig = {
  appId: 'my-app',
  maxActiveRooms: 6,
  autoReconnect: true,
  persistence: 'none',
}
const client: GritosClient = createGritosClient(config)
const room = await client.joinRoom('support-lobby')
const off = client.on('message:received', ({ message }: ClientEventMap['message:received']) => {
  console.log(message.authorNick, message.text)
})
const sent = client.sendMessage(room.roomId, 'hello from the SDK', { ttl: 600 })
console.log(sent?.id, sent?.ts)
client.sendTyping(room.roomId, true)
client.setTopic(room.roomId, 'today: onboarding')
client.toggleReaction(room.roomId, 'wire-id', '👍')
client.setShareHistory(false)
const rooms = client.getRooms()
const feed: readonly Message[] = rooms[0]?.messages ?? []
console.log(room.mode, room.hasPassword, room.selfPeerId, feed.length)
client.mute('ABCD1234ABCD1234ABCD1234ABCD1234', 'spam-bot')
client.unmute('ABCD1234ABCD1234ABCD1234ABCD1234')
const identity = client.getIdentity()
console.log(identity?.nickname, identity?.fingerprint)
client.setNickname('alias')
const next = await client.regenerateIdentity()
console.log(next?.createdAt)
const sealed = await client.joinRoom('ops', { mode: 'sealed', passphrase: 'opensesame' })
const priv = await client.joinRoom('backroom', { mode: 'private', password: 'letmein' })
console.log(sealed.mode, sealed.status, priv.roomId)
off()
await client.panic()
const err: CoreError = new CoreError('missing_app_id')
console.log(err.code, err.params)
client.destroy()
`

/** docs/sdk.md §4.5: every capability subpath attach + its main surface. */
const CORE_CAPABILITIES = `import { createGritosClient } from '@gritos/core'
import { withData } from '@gritos/core/data'
import { withDirectMessages } from '@gritos/core/dm'
import { withBoard } from '@gritos/core/board'
import { withCalls } from '@gritos/core/calls'
import { withFileTransfer } from '@gritos/core/files'
import type { ClientAppDataEvent } from '@gritos/core/data'

const client = createGritosClient({ appId: 'caps' })
const room = await client.joinRoom('caps-room')

const { data } = withData(client, { maxMessagesPerMinute: 240 })
const accepted: boolean = data.sendData(room.roomId, 'game.ready', { ready: true })
const offFrame = data.onData(room.roomId, 'game.ready', (event: ClientAppDataEvent) => {
  console.log(event.peerId, event.fingerprint, event.payload)
})
const offDataError = data.on('error', (e) => console.log(e.code, e.reason, e.topic))

const { dm } = withDirectMessages(client, { dmPolicy: 'everyone' })
const opened: boolean = dm.open('peer-1')
const pin = dm.pinStatus('peer-1')
console.log(pin.pinned, pin.fingerprint, pin.verified, dm.peerFingerprint('peer-1'))
const verdict = await dm.verifyContact('peer-1', 'ABCD1234ABCD1234ABCD1234ABCD1234')
console.log(verdict)
dm.setPolicy('contacts')
const envelope = await dm.send('peer-1', 'sealed note', { ttl: 300 })
console.log(envelope?.id)
dm.sendTyping('peer-1', true)
console.log(dm.channels().length, dm.policy())

const { board } = withBoard(client)
const handle = board.room(room.roomId)
if (handle !== null) {
  const stroke = handle.createStroke({ tool: 'pen', color: 6, size: 4, pts: [0, 0, 100, 100], done: true })
  if (stroke !== null) handle.draw(stroke)
  handle.onChange(() => console.log(handle.snapshot()?.strokes.length, handle.selfAuthorId()))
  handle.undo([]); handle.clearOwn(); handle.requestSync()
}

const { calls } = withCalls(client)
const snapshot = calls.snapshot()
console.log(snapshot.sessions, await calls.toggleCamera('peer-1'), calls.toggleMicrophone('peer-1'))

const { files } = withFileTransfer(client)
files.on('offer', (offer) => console.log(offer.key, offer.roomId))
console.log(files.records().length)

offFrame(); offDataError()
client.destroy()
`

/** docs/sdk.md §5: the widget's imperative API + typed host events. */
const WIDGET_CONSUMER = `import {
  mountGritosWidget,
  GritosChatElement,
  GRITOS_CHAT_EVENTS,
  DEFAULT_WIDGET_APP_ID,
} from '@gritos/widget'
import type { GritosChatMessageDetail, GritosWidgetHandle } from '@gritos/widget'

console.log(DEFAULT_WIDGET_APP_ID, GRITOS_CHAT_EVENTS.ready, GRITOS_CHAT_EVENTS.closed)
const handle: GritosWidgetHandle = mountGritosWidget('#chat-host', {
  room: 'class-101',
  appId: 'my-site',
  mode: 'launcher',
  launcherLabel: 'Talk to someone now',
  roomMode: 'sealed',
  passphrase: 'weekly-secret',
  features: 'typing,panic',
  persistence: 'none',
  lang: 'en',
  theme: 'dark',
})
const element: GritosChatElement = handle.element
element.addEventListener('gritos:message', (event) => {
  const detail = (event as CustomEvent<GritosChatMessageDetail>).detail
  console.log(detail.direction, detail.message.authorNick, detail.message.own)
})
element.addEventListener('gritos:closed', (event) => {
  const detail = (event as CustomEvent<{ reason: 'user' | 'panic' }>).detail
  console.log(detail.reason)
})
void element.join().catch((e: unknown) => console.log((e as { code?: string }).code))
element.send('from the host page')
console.log(element.joined, element.roomId, element.appId)
void element.panic()
void element.leave()
handle.destroy()
`

/** docs/sdk.md §2.3 + §6: the provider, the core hooks, the prototype chat
 * and both companion subpaths. */
const REACT_CONSUMER = `import {
  GritosProvider,
  useGritosClient,
  useGritosRoom,
  useGritosMessages,
  useGritosPresence,
  useGritosIdentity,
  GritosChat,
} from '@gritos/react'
import { useGritosData } from '@gritos/react/data'
import { useGritosDm } from '@gritos/react/dm'
import type { Message } from '@gritos/react'

function Chat() {
  const room = useGritosRoom('support-lobby')
  const feed = useGritosMessages(room.roomId ?? '')
  const presence = useGritosPresence(room.roomId ?? '')
  const identity = useGritosIdentity()
  const client = useGritosClient()
  const data = useGritosData(room.roomId ?? '', 'cursors.position')
  const dm = useGritosDm('peer-1')
  return (
    <>
      <button onClick={() => void room.join().catch(() => {})}>Join</button>
      <ul>
        {feed.messages.map((m) => (
          <li key={m.id}>{m.authorNick}: {m.text}</li>
        ))}
      </ul>
      <button onClick={() => feed.send('hello!', { ttl: 60 })}>Send</button>
      <button onClick={() => feed.react('wire-id', '👍')}>React</button>
      <button onClick={() => feed.setTopic('focus')}>Topic</button>
      <span>{room.status} · {room.peers.length} · {presence.typingPeers.length} typing</span>
      <span>{identity.nickname} · {identity.fingerprint}</span>
      <GritosChat
        roomName="prototype"
        options={{ mode: 'sealed', passphrase: 's' }}
        title="#prototype"
        renderMessage={(m: Message) => <em key={m.id}>{m.text}</em>}
      />
      <button onClick={() => data.send({ x: 1, y: 2 })}>Cursor</button>
      <button onClick={() => void dm.send('sealed note')}>DM</button>
      <span>{client === null ? 'no client' : 'client live'} · {dm.channel?.messages.length ?? 0}</span>
    </>
  )
}

export default function App() {
  return (
    <GritosProvider config={{ appId: 'my-app', maxActiveRooms: 6, persistence: 'none' }}>
      <Chat />
    </GritosProvider>
  )
}
`

// ---------------------------------------------------------------------------
// The recipe modules (examples/sdk/*/app.js), rewritten to package specifiers
// ---------------------------------------------------------------------------

/** Maps a recipe's LOCAL dist import onto the post-publish package
 * specifier: `…/packages/core/dist/index.js` → `@gritos/core`, and the
 * capability modules onto their subpaths. */
function rewriteRecipeImports(source: string): string {
  return source
    .replace(/(?:\.\.\/)+packages\/core\/dist\/index\.js/g, '@gritos/core')
    .replace(/(?:\.\.\/)+packages\/core\/dist\/(dm|data|board|calls|files)\.js/g, '@gritos/core/$1')
}

const RECIPES: readonly { name: string; module: string; kind: 'core' | 'widget' }[] = [
  { name: 'doc-annotations', module: 'examples/sdk/doc-annotations/app.js', kind: 'core' },
  { name: 'game-lobby', module: 'examples/sdk/game-lobby/app.js', kind: 'core' },
  { name: 'p2p-trade-chat', module: 'examples/sdk/p2p-trade-chat/app.js', kind: 'core' },
  { name: 'anonymous-dropbox', module: 'examples/sdk/anonymous-dropbox/app.js', kind: 'widget' },
  { name: 'support-line', module: 'examples/sdk/support-line/app.js', kind: 'widget' },
]

// The JS checking pass: DOM null-narrowing and implicit-any are noise for a
// plain-JS recipe; everything else (unknown members, wrong literal unions,
// wrong option fields, missing exports) is exactly the drift this suite
// exists to catch.
const CHECK_JS_ARGS = ['--allowJs', '--checkJs', '--strictNullChecks', 'false', '--noImplicitAny', 'false']

describe('SDK consumer type-check against the built declarations (issue #441)', () => {
  it('the suite always pins its own coverage: every package specifier is exercised', () => {
    const samples = CORE_HEADLESS + CORE_CAPABILITIES + WIDGET_CONSUMER + REACT_CONSUMER
    for (const specifier of [
      "'@gritos/core'",
      "'@gritos/core/dm'",
      "'@gritos/core/files'",
      "'@gritos/core/board'",
      "'@gritos/core/calls'",
      "'@gritos/core/data'",
      "'@gritos/widget'",
      "'@gritos/react'",
      "'@gritos/react/data'",
      "'@gritos/react/dm'",
    ]) {
      expect(samples).toContain(specifier)
    }
    // The recipe sources exist and carry their module (the HTML vocabulary
    // itself is pinned by tests/sdkRecipes.test.ts).
    expect(existsSync(join(ROOT, 'examples/sdk/class-discussion/index.html'))).toBe(true)
    for (const recipe of RECIPES) {
      expect(existsSync(join(ROOT, recipe.module)), recipe.module).toBe(true)
    }
  })

  it.runIf(sdkBuilt)(
    'a TypeScript consumer compiles against the core/widget/react .d.ts exports',
    { timeout: 180_000 },
    () => {
      const workspace = makeWorkspace()
      try {
        const files = [
          ['core-headless.ts', CORE_HEADLESS],
          ['core-capabilities.ts', CORE_CAPABILITIES],
          ['widget-embed.ts', WIDGET_CONSUMER],
        ].map(([name, code]) => {
          const file = join(workspace, name)
          writeFileSync(file, code)
          return file
        })
        const reactFile = join(workspace, 'react-app.tsx')
        writeFileSync(reactFile, REACT_CONSUMER)
        expect(tsc(files)).toBeDefined()
        expect(tsc([reactFile], ['--jsx', 'react-jsx'])).toBeDefined()
      } finally {
        rmSync(workspace, { recursive: true, force: true })
      }
    },
  )

  it.runIf(sdkBuilt)(
    'every recipe app module compiles against the package declarations (post-publish spelling)',
    { timeout: 180_000 },
    () => {
      const workspace = makeWorkspace()
      try {
        const files = RECIPES.map((recipe) => {
          const raw = readFileSync(join(ROOT, recipe.module), 'utf8')
          const file = join(workspace, `${recipe.name}.js`)
          writeFileSync(file, rewriteRecipeImports(raw))
          return file
        })
        expect(tsc(files, CHECK_JS_ARGS)).toBeDefined()
      } finally {
        rmSync(workspace, { recursive: true, force: true })
      }
    },
  )
})
