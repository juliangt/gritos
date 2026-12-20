/**
 * Recipe 5 — match lobby app module (issue #441).
 *
 * Match-ID room: lobby chat + the ephemeral app-data channel, on the
 * headless `@gritos/core` client. The import paths point at the LOCAL
 * build (this repo today); after npm publish they become `@gritos/core`
 * and `@gritos/core/data` — identical API (this module is compile-checked
 * against the built declarations by tests/sdkConsumerTypes.test.ts).
 */
import { createGritosClient } from '../../../packages/core/dist/index.js'
import { withData } from '../../../packages/core/dist/data.js'

/**
 * Builds the RF-02-valid room name from the match id in the URL fragment:
 * `match-<slug>`, total ≤ 32 chars of [a-z0-9_-].
 * @param {string} hash
 * @returns {string}
 */
function matchRoomName(hash) {
  const slug = hash
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^match-/, '')
    .slice(0, 26)
  return `match-${slug === '' ? 'default' : slug}`
}

const roomName = matchRoomName(location.hash.replace(/^#/, ''))
document.getElementById('room-name').textContent = roomName

// ONE client per page (a second live one throws `already_initialized`).
// persistence stays at the zero-trace 'none' default: matches leave nothing.
const client = createGritosClient({
  appId: globalThis['GRITOS_SDK_APP_ID'] ?? 'game-lobby-demo', // shared preload — examples/sdk/config.js
})

const statusEl = document.getElementById('status')
const feedEl = document.getElementById('feed')
const playersEl = document.getElementById('players')
const framesEl = document.getElementById('frames')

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

// -- lobby chat (docs/sdk.md §4.3) -------------------------------------------

client.on('room:status', ({ status }) => {
  statusEl.textContent = status
})
client.on('message:received', ({ message }) => addRow(message.authorNick, message.text, false))

/**
 * @param {import('@gritos/core').Peer} peer
 */
function playerLabel(peer) {
  return `${peer.nickname} (${peer.id.slice(0, 6)}…)`
}

const readyFlags = new Map() // peerId -> boolean (app-data frames only)

/**
 * @param {string} peerId
 */
function isReady(peerId) {
  return readyFlags.get(peerId) === true
}

function renderPlayers() {
  const room = client.getRooms().find((entry) => entry.name === roomName)
  playersEl.textContent = ''
  if (room === null) return
  const rows = [
    { id: 'self', label: `${client.getIdentity()?.nickname ?? 'you'} (you)` },
    ...room.peers.map((peer) => ({ id: peer.id, label: playerLabel(peer) })),
  ]
  for (const row of rows) {
    const item = document.createElement('li')
    item.textContent = `${isReady(row.id) ? '✔ ready' : '… waiting'} — ${row.label}`
    playersEl.append(item)
  }
}

// -- join ---------------------------------------------------------------------

const handle = await client.joinRoom(roomName)
renderPlayers()

// -- the ephemeral app-data channel (@gritos/core/data, docs/sdk.md §4.5) ----

const { data } = withData(client, { maxMessagesPerMinute: 240 })

const TOPIC_READY = 'lobby.ready' // namespaced topic: 1..64 chars, [A-Za-z0-9][A-Za-z0-9._:~-]*
const TOPIC_TICK = 'game.tick'

// Subscribes per room+topic; returns the unsubscribe function. Frames carry
// the sender's peerId and its crypto-trusted fingerprint (null until the
// peer announces keys).
data.onData(handle.roomId, TOPIC_READY, (event) => {
  const frame = /** @type {{ ready?: boolean }} */ (event.payload)
  readyFlags.set(event.peerId, frame.ready === true)
  renderPlayers()
  framesEl.textContent = `ready frame from ${event.peerId.slice(0, 6)}…: ${JSON.stringify(frame)}`
})

data.onData(handle.roomId, TOPIC_TICK, (event) => {
  framesEl.textContent = `tick from ${event.peerId.slice(0, 6)}…: ${JSON.stringify(event.payload)}`
})

// Send rejections are DROPPED SAFELY (sendData returns false) — the reason
// rides the capability's structured error stream, never an exception.
data.on('error', ({ reason, topic }) => {
  framesEl.textContent = `frame dropped (${reason}) on topic ${topic ?? '?'}`
})

// -- host controls -------------------------------------------------------------

const readyBtn = document.getElementById('ready-btn')
let selfReady = false

readyBtn.addEventListener('click', () => {
  selfReady = !selfReady
  readyFlags.set('self', selfReady)
  readyBtn.classList.toggle('ready', selfReady)
  readyBtn.textContent = selfReady ? 'Cancel ready' : "I'm ready"
  renderPlayers()
  // Broadcast: `false` would mean a safe drop (unknown room, rate cap...).
  data.sendData(handle.roomId, TOPIC_READY, { ready: selfReady })
})

document.getElementById('whisper-btn').addEventListener('click', () => {
  const room = client.getRooms().find((entry) => entry.name === roomName)
  const first = room?.peers[0]
  if (first === undefined) {
    framesEl.textContent = 'no peer to whisper to yet'
    return
  }
  // Directed frame: the transport-level `to` targeting — other peers never
  // receive the bytes at all (not a "hidden broadcast").
  data.sendData(handle.roomId, TOPIC_TICK, { pulse: Date.now() }, { to: first.id })
  framesEl.textContent = `tick sent to ${playerLabel(first)}`
})

// Presence refreshes the lobby list (nicknames refine with presence).
client.on('peer:joined', renderPlayers)
client.on('peer:left', () => {
  renderPlayers()
})
client.on('peer:updated', renderPlayers)

// -- composer -------------------------------------------------------------------

const composerForm = document.getElementById('composer')
const draftInput = /** @type {HTMLInputElement} */ (document.getElementById('draft'))

composerForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const text = draftInput.value.trim()
  if (text === '') return
  client.sendMessage(handle.roomId, text)
  addRow(client.getIdentity()?.nickname ?? 'you', text, true)
  draftInput.value = ''
})

// Teardown: idempotent; the zero-trace default leaves nothing on disk.
window.addEventListener('pagehide', () => {
  client.destroy()
})
