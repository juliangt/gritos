/**
 * Recipe 6 — P2P trade chat app module (issue #441).
 *
 * Custom relays + a private (password) room + sealed E2EE direct messages
 * + the TOFU fingerprint verification flow, on the headless `@gritos/core`
 * client and its `@gritos/core/dm` capability. The import paths point at
 * the LOCAL build (this repo today); after npm publish they become
 * `@gritos/core` and `@gritos/core/dm` — identical API (this module is
 * compile-checked against the built declarations by
 * tests/sdkConsumerTypes.test.ts).
 */
import { createGritosClient } from '../../../packages/core/dist/index.js'
import { withDirectMessages } from '../../../packages/core/dist/dm.js'

// -- configuration ------------------------------------------------------------

const statusEl = document.getElementById('status')
const peersEl = document.getElementById('peers')
const dmFeedEl = document.getElementById('dm-feed')
const pinStateEl = document.getElementById('pin-state')
const keyWarningEl = document.getElementById('key-warning')
const verifyResultEl = document.getElementById('verify-result')

// ONE client per page. Custom relays: the metadata leg is YOUR
// infrastructure (docs/sdk.md §4.1, §5 of docs/sdk-security.md). Zero
// persistence default: TOFU pins live in JS memory for the session —
// per-session pinning (docs/zero-trace.md); persisted deployments opt into
// `persistence: 'localStorage'` and get `gritos:tofu` records instead.
const client = createGritosClient({
  appId: globalThis['GRITOS_SDK_APP_ID'] ?? 'otc-demo', // shared preload — examples/sdk/config.js
  relays: ['wss://relay.otc-desk.example', 'wss://relay.backup.example'],
  nickname: `trader-${Math.floor(Math.random() * 900 + 100)}`,
})

const { dm } = withDirectMessages(client, { dmPolicy: 'everyone' })

// -- join the private lounge ---------------------------------------------------

const handle = await client.joinRoom('otc-lounge', {
  mode: 'private',
  password: 'demo-password', // discovery AND room payloads keyed from name+password
})

client.on('room:status', ({ status }) => {
  statusEl.textContent = status
})

// -- counterparties (presence with crypto-trusted fingerprints) ----------------

let selectedPeer = null

function renderPeers() {
  const room = client.getRoom(handle.roomId)
  peersEl.textContent = ''
  if (room === null) return
  for (const peer of room.peers) {
    const card = document.createElement('div')
    card.className = 'peer'

    const name = document.createElement('div')
    name.textContent = peer.nickname
    card.append(name)

    if (peer.fingerprint !== null) {
      const fp = document.createElement('div')
      fp.className = 'fp'
      fp.textContent = peer.fingerprint // keys-derived, NEVER self-declared
      card.append(fp)
      renderPinBadges(card, peer.id)
    } else {
      const fp = document.createElement('div')
      fp.className = 'fp'
      fp.textContent = 'fingerprint pending (keys announce not received)'
      card.append(fp)
    }

    const openButton = document.createElement('button')
    openButton.type = 'button'
    openButton.textContent = `Open DM with ${peer.nickname}`
    openButton.addEventListener('click', () => {
      // Opens (or reuses) the room-backed channel: syncs the TOFU pin from
      // the keys-derived fingerprint and focuses the thread. `false` when
      // the peer shares no active room.
      selectedPeer = dm.open(peer.id) ? peer.id : null
      if (selectedPeer === null) statusEl.textContent = 'peer unavailable'
      else renderPinState()
    })
    card.append(openButton)
    peersEl.append(card)
  }
}

/**
 * The per-session TOFU pin badges for one counterparty.
 * @param {HTMLElement} card
 * @param {string} peerId
 */
function renderPinBadges(card, peerId) {
  const status = dm.pinStatus(peerId)
  if (!status.pinned) return
  const badge = document.createElement('span')
  if (status.verified) {
    badge.className = 'badge ok'
    badge.textContent = '✓ verified'
  } else {
    badge.className = 'badge warn'
    badge.textContent = 'TOFU pinned (unverified)'
  }
  card.append(badge)
}

function renderPeersSoon() {
  renderPeers()
  renderPinState()
}

client.on('peer:joined', renderPeersSoon)
client.on('peer:left', renderPeersSoon)
client.on('peer:updated', renderPeersSoon)
client.on('dm:channel', renderPinState)
client.on('dm:verified', renderPinState)

// -- the sealed DM thread --------------------------------------------------------

/**
 * @param {string} nick
 * @param {string} text
 * @param {boolean} own
 */
function addDmRow(nick, text, own) {
  const row = document.createElement('li')
  if (own) row.className = 'own'
  const nickSpan = document.createElement('span')
  nickSpan.className = 'nick'
  nickSpan.textContent = nick
  row.append(nickSpan, document.createTextNode(text))
  dmFeedEl.append(row)
  dmFeedEl.scrollTop = dmFeedEl.scrollHeight
}

client.on('dm:message', ({ channelKey, message }) => {
  // The room-backed channel key IS the transport peerId.
  if (channelKey !== selectedPeer) return
  addDmRow(message.authorNick, message.text, false)
})

const composerForm = document.getElementById('composer')
const draftInput = /** @type {HTMLInputElement} */ (document.getElementById('draft'))

composerForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const text = draftInput.value.trim()
  if (text === '' || selectedPeer === null) return
  void dm
    .send(selectedPeer, text)
    // Resolves the sealed envelope, or `null` when refused/queued — a peer
    // that is merely away gets the QUEUED echo visible in the channel.
    .then((envelope) => {
      if (envelope === null) statusEl.textContent = 'DM refused (peer gone or incompatible)'
      else addDmRow('you', text, true)
    })
    .catch(() => {})
  draftInput.value = ''
})

// -- the TOFU verification flow ---------------------------------------------------

/**
 * Re-renders the pin banner for the selected counterparty.
 */
function renderPinState() {
  if (selectedPeer === null) {
    pinStateEl.textContent = ''
    return
  }
  const status = dm.pinStatus(selectedPeer)
  const live = dm.peerFingerprint(selectedPeer)
  pinStateEl.textContent =
    `pin: ${status.pinned ? status.fingerprint?.slice(0, 16) + '…' : 'none'}` +
    ` · live: ${live === null ? 'unknown' : live.slice(0, 16) + '…'}` +
    (status.verified ? ' · ✓ verified' : '')
}

// The key-change warning CANNOT be silenced: the pinned fingerprint no
// longer matching the live one keeps `dm:key_changed` true until a genuine
// re-verification. Treat every flip as a stop-the-world event.
client.on('dm:key_changed', ({ channelKey, keyChanged }) => {
  if (channelKey !== selectedPeer) return
  keyWarningEl.style.display = keyChanged ? 'block' : 'none'
})

document.getElementById('verify-btn').addEventListener('click', () => {
  if (selectedPeer === null) {
    verifyResultEl.textContent = 'open a DM first'
    return
  }
  const payload = /** @type {HTMLInputElement} */ (document.getElementById('verify-input')).value
  void dm
    .verifyContact(selectedPeer, payload)
    .then((verdict) => {
      // 'verified'   — exact match with the LIVE keys-derived fingerprint;
      //                the ✓ mark is now stored on the channel's pin.
      // 'mismatch'   — the published fingerprint is NOT this peer's.
      // 'unknown-peer' — the peer's keys announce has not landed yet.
      // 'invalid-payload' — the pasted text is not a contact fingerprint.
      verifyResultEl.textContent = verdict
      renderPinState()
    })
    .catch(() => {})
})

// Teardown: idempotent; the zero-trace default leaves nothing on disk.
window.addEventListener('pagehide', () => {
  client.destroy()
})
