/**
 * Recipe 2 — "Document annotations" app module (issue #441).
 *
 * Document-URL/hash-bound review room + optional shared board, on the
 * headless `@gritos/core` client. The import paths below point at the
 * LOCAL build (what works in this repo today); after npm publish they
 * become the package specifiers `@gritos/core` and `@gritos/core/board`
 * — the API is identical (the recipe module is compile-checked against
 * the built declarations by tests/sdkConsumerTypes.test.ts).
 */
import { createGritosClient } from '../../../packages/core/dist/index.js'
import { withBoard } from '../../../packages/core/dist/board.js'

/** The engine's fixed board space (docs/sdk.md §4.5) — the recipe maps the
 * rendered canvas onto it linearly. */
const BOARD_WIDTH = 10000
const BOARD_HEIGHT = 7000

/**
 * Derives the RF-02-valid room name from the document URL fragment.
 * The engine gate is `[a-z0-9_-]{1,32}` after normalization, so the
 * slug pass keeps this recipe honest for ANY hash a teammate pastes.
 * @param {string} hash
 * @returns {string}
 */
function roomNameFromHash(hash) {
  const slug = hash
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return slug === '' ? 'doc-review' : slug
}

const roomName = roomNameFromHash(location.hash.replace(/^#/, ''))
document.getElementById('room-name').textContent = roomName

/**
 * The client: ONE per page (the engine's guardrail — a second live client
 * throws `already_initialized`). `persistence` is unset on purpose: the
 * zero-trace `'none'` default keeps every record in memory (docs/sdk.md §4.1).
 */
const client = createGritosClient({
  appId: globalThis['GRITOS_SDK_APP_ID'] ?? 'doc-annotations-demo', // shared preload — examples/sdk/config.js
  nickname: `reviewer-${Math.floor(Math.random() * 900 + 100)}`,
})

const statusEl = document.getElementById('status')
const peerCountEl = document.getElementById('peer-count')
const feedEl = document.getElementById('feed')

/**
 * @param {string} nick
 * @param {string} text
 * @param {boolean} own
 */
function addRow(nick, text, own) {
  const row = document.createElement('li')
  if (own) row.className = 'own'
  const nickSpan = document.createElement('span')
  nickSpan.className = 'nick'
  nickSpan.textContent = nick
  row.append(nickSpan, document.createTextNode(text))
  feedEl.append(row)
  feedEl.scrollTop = feedEl.scrollHeight
}

function renderPeerCount() {
  const room = client.getRooms().find((entry) => entry.name === roomName)
  peerCountEl.textContent = room === null ? '' : `${room.peers.length + 1} in room`
}

// -- the typed event surface (docs/sdk.md §4.3) -----------------------------

client.on('room:status', ({ status }) => {
  statusEl.textContent = status
})
client.on('message:received', ({ message }) => addRow(message.authorNick, message.text, false))
client.on('peer:joined', () => renderPeerCount())
client.on('peer:left', () => renderPeerCount())
client.on('peer:updated', () => renderPeerCount())
client.on('error', ({ code }) => {
  statusEl.textContent = `error: ${code}`
})

// -- join --------------------------------------------------------------------

const handle = await client.joinRoom(roomName)
renderPeerCount()

// -- chat composer -----------------------------------------------------------

const composerForm = document.getElementById('composer')
const draftInput = /** @type {HTMLInputElement} */ (document.getElementById('draft'))
let typingSent = false
let typingIdle = 0

draftInput.addEventListener('input', () => {
  if (!typingSent) {
    typingSent = true
    client.sendTyping(handle.roomId, true)
  }
  clearTimeout(typingIdle)
  typingIdle = setTimeout(() => {
    typingSent = false
    client.sendTyping(handle.roomId, false)
  }, 2000)
})

composerForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const text = draftInput.value.trim()
  if (text === '') return
  client.sendMessage(handle.roomId, text)
  // The local echo lands synchronously in the client state (no event fires
  // for own messages), so the row is rendered here — exactly what a peer's
  // client does when `message:received` delivers it to them.
  addRow(client.getIdentity()?.nickname ?? 'me', text, true)
  draftInput.value = ''
})

// -- the optional shared board (@gritos/core/board, docs/sdk.md §4.5) --------

const { board } = withBoard(client)
const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('board'))
const ctx = canvas.getContext('2d')

/**
 * The wire palette is 12 author slots; VALUES are the host's choice —
 * the engine stores the INDEX only. These hexes mirror the SPA's theme.
 */
const PALETTE = [
  '#7c3aed', '#dc2626', '#ea580c', '#d97706', '#16a34a', '#0d9488',
  '#2563eb', '#4f46e5', '#db2777', '#9333ea', '#475569', '#0f172a',
]

/**
 * One stroke as the board stores it (the wire stroke plus the author). The
 * shape is `import('@gritos/core/board').BoardHandle['snapshot']`'s rows —
 * spelled here so the recipe reads standalone.
 * @typedef {object} RecipeStroke
 * @property {string} id
 * @property {number} seq
 * @property {'pen' | 'eraser'} tool
 * @property {number} color
 * @property {2 | 4 | 8 | 16} size
 * @property {number[]} pts
 * @property {boolean} done
 * @property {string} author
 */

/** @param {RecipeStroke} stroke */
function drawStroke(stroke) {
  const scaleX = canvas.width / BOARD_WIDTH
  const scaleY = canvas.height / BOARD_HEIGHT
  ctx.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over'
  ctx.strokeStyle = PALETTE[stroke.color] ?? PALETTE[0]
  ctx.lineWidth = Math.max(1, stroke.size * scaleX)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  for (let p = 0; p + 1 < stroke.pts.length; p += 2) {
    const x = stroke.pts[p] * scaleX
    const y = stroke.pts[p + 1] * scaleY
    if (p === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.stroke()
  ctx.globalCompositeOperation = 'source-over'
}

/** Repaints the whole board from the handle's snapshot (immutable state). */
function repaint() {
  const snap = boardHandle?.snapshot() ?? null
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  if (snap !== null) for (const stroke of snap.strokes) drawStroke(stroke)
}

let boardHandle = board.room(handle.roomId)
if (boardHandle !== null) {
  boardHandle.onChange(repaint)
  boardHandle.requestSync() // the catch-up ask — call it on board OPEN
  repaint()
}

// Pointer drawing: progressive upserts while dragging, `done` on release.
let activeId = null
let points = []
let tool = /** @type {'pen' | 'eraser'} */ ('pen')

/** @param {PointerEvent} event */
function toBoardX(event) {
  const rect = canvas.getBoundingClientRect()
  return Math.round(((event.clientX - rect.left) / rect.width) * BOARD_WIDTH)
}
/** @param {PointerEvent} event */
function toBoardY(event) {
  const rect = canvas.getBoundingClientRect()
  return Math.round(((event.clientY - rect.top) / rect.height) * BOARD_HEIGHT)
}

/**
 * Builds a wire-valid stroke through the handle (createStroke fills the id
 * and the per-author seq, and runs the wire's own validation gate) and
 * applies it with draw() — the local fold IS the render source.
 * @param {boolean} done
 */
function pushStroke(done) {
  if (boardHandle === null) return
  const stroke = boardHandle.createStroke({
    tool,
    color: 6,
    size: 4,
    pts: points,
    done,
    ...(activeId !== null ? { id: activeId } : {}),
  })
  if (stroke !== null) boardHandle.draw(stroke)
}

canvas.addEventListener('pointerdown', (event) => {
  if (boardHandle === null) return
  activeId = crypto.randomUUID()
  points = [toBoardX(event), toBoardY(event)]
  pushStroke(false)
  canvas.setPointerCapture(event.pointerId)
})
canvas.addEventListener('pointermove', (event) => {
  if (activeId === null) return
  points.push(toBoardX(event), toBoardY(event))
  pushStroke(false)
})
canvas.addEventListener('pointerup', (event) => {
  if (activeId === null) return
  points.push(toBoardX(event), toBoardY(event))
  pushStroke(true)
  activeId = null
})

document.getElementById('tool-pen').addEventListener('click', () => {
  tool = 'pen'
})
document.getElementById('tool-eraser').addEventListener('click', () => {
  tool = 'eraser'
})
document.getElementById('undo').addEventListener('click', () => {
  // Author-scoped undo (R4): removes ONLY this user's strokes, on every
  // peer — the ids are filtered by the engine's own author stamp.
  const snap = boardHandle?.snapshot()
  if (boardHandle === null || snap === null) return
  const mine = snap.strokes
    .filter((stroke) => stroke.author === boardHandle.selfAuthorId())
    .map((stroke) => stroke.id)
  boardHandle.undo(mine)
})
document.getElementById('clear-own').addEventListener('click', () => {
  boardHandle?.clearOwn()
})

// Teardown: destroy() is idempotent; in the zero-trace default nothing was
// ever written to storage, so there is nothing to wipe afterwards.
window.addEventListener('pagehide', () => {
  client.destroy()
})
