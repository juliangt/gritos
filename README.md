<div align="center">

<img src="public/favicon.svg" width="80" alt="gritos logo" />

# gritos

### Serverless P2P chat that runs entirely in your browser

**No server. No accounts. No trace.**
Messages travel browser-to-browser over WebRTC data channels — peers find each
other through public Nostr relays — and disappear when the tabs do.

[![Stable release](https://img.shields.io/github/v/tag/juliangt/gritos?label=stable&sort=semver)](https://github.com/juliangt/gritos/releases)
[![Tests](https://img.shields.io/endpoint?url=https://juliangt.github.io/gritos/badges/tests.json&logo=vitest&logoColor=yellow)](https://github.com/juliangt/gritos/actions/workflows/deploy-pages.yml)
[![License: MIT](https://img.shields.io/github/license/juliangt/gritos)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![Zustand](https://img.shields.io/badge/Zustand-5-fa8072)](https://github.com/pmndrs/zustand)
[![WebRTC P2P](https://img.shields.io/badge/P2P-Trystero_·_WebRTC-F55D5D)](https://github.com/dmotz/trystero)
[![Node](https://img.shields.io/badge/node-%E2%89%A5_26-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-21c05d)](https://github.com/juliangt/gritos/issues)

[Getting started](#getting-started) · [Features](#features) · [SDK](#sdk) · [Architecture](#architecture) · [Security](#security) · [Limitations](#limitations) · [Docs](#documentation)

</div>

## What is gritos?

Gritos is a chat with no backend at all: the static bundle is the whole app, and the peers _are_ the network. Open the page, pick a nickname, share a room name — whoever opens the same name joins the same swarm, and everything you said dies with the tabs.

- 🛰️ **Zero infrastructure** — host a static bundle anywhere; discovery rides public Nostr relays, conversation flows browser-to-browser.
- 🔒 **Encrypted where it matters** — DTLS transport, plus Web Crypto payload encryption for password rooms and direct messages, with session-ephemeral DM keys.
- 💨 **Ephemeral by design** — messages exist only in RAM. Nothing to leak, sell or subpoena.
- 🕵️ **No accounts** — identity is a locally generated keypair plus a nickname; your 128-bit fingerprint is your name.
- 📲 **Installable & multilingual** — a PWA (English, Spanish, Portuguese) that launches in its own window and boots its shell offline.

![Two gritos peers in a public room: relay discovery, direct WebRTC chat, ✓✓ receipts, Markdown, reactions and the public-room mode badge](docs/img/chat.png)

## SDK

The same engine ships as an **embeddable SDK**: add real-time, zero-backend chat to any site or app in five lines of code — no server, no API keys, no per-monthly-active-user billing, and **nothing stored anywhere by default** (`persistence: 'none'` — zero writes to `localStorage`, `sessionStorage` or IndexedDB; what that promise covers and what it cannot: [zero-trace mode](docs/zero-trace.md)).

| Package | Surface | Built for |
| --- | --- | --- |
| `@gritos/core` | `createGritosClient(config)` — headless rooms (public / private / sealed), messages (TTL, replies, reactions, receipts, topics), identity & moderation, typed events; optional tree-shakable modules: `@gritos/core/dm`, `/files`, `/board`, `/calls`, `/data` | Web apps, indie multiplayer games, collaborative tooling |
| `@gritos/widget` | `<gritos-chat>` — a zero-build Web Component with Shadow DOM isolation, CSS-variable theming, inline & floating-launcher modes, keyboard/ARIA accessibility and an opt-in panic quick-exit | Any static site — plain HTML, GitHub Pages, Astro, or no framework at all |
| `@gritos/react` | `<GritosProvider>` + hooks (`useGritosRoom`, `useGritosMessages`, `useGritosPresence`, `useGritosIdentity`, plus `./data` and `./dm` companions) — StrictMode-safe, SSR-safe, React 19 | React / Next.js apps |

**Five lines in a static page** (`@gritos/widget`):

```html
<script src="https://juliangt.github.io/gritos/sdk/1.4.0/widget.iife.js"
        integrity="sha384-…" crossorigin="anonymous"></script>

<gritos-chat app-id="my-site" room="class-101"></gritos-chat>
```

**Five lines in TypeScript** (`@gritos/core`):

```js
import { createGritosClient } from '@gritos/core'

const client = createGritosClient({ appId: 'my-app' })
const room = await client.joinRoom('support-lobby')
const off = client.on('message:received', ({ message }) => console.log(message.authorNick, message.text))
client.sendMessage(room.roomId, 'hello from the SDK')
```

Six copy-paste recipes for the target scenarios — a classroom discussion, a document-annotated devtools room, an anonymous whistleblowing drop, a "talk to someone now" support line, a game lobby with a custom ephemeral data channel, and a Web3 P2P trade chat — live in **[`examples/sdk/`](examples/sdk/)**, next to the runnable widget demos ([`gritos-chat.html`](examples/gritos-chat.html), plus the `-branded` and `-launcher` siblings — one widget per page). Embedding security (CSP, SRI pinning, iframe sandbox, and the honest WebRTC/Tor/relay threat model for embedders): **[docs/sdk-security.md](docs/sdk-security.md)**.

> The embed URL above is the version-pinned GitHub Pages path the **1.4.0 release** deploys (`https://juliangt.github.io/gritos/sdk/1.4.0/widget.iife.js`). Until that release ships, build the packages from this repo — `npm run build:sdk` → `packages/*/dist` — and point the `<script>` at the local file; the SDK guide documents both paths.

Quickstart, package reference and the full TypeScript API: **[docs/sdk.md](docs/sdk.md)**.

## Features

A keyboard-first, two-pane chat — quick switcher (`Ctrl/Cmd+K`), room cycling (`Alt+↑`/`Alt+↓`), sidebar toggle (`Ctrl/Cmd+B`), panic wipe (`Ctrl/Cmd+Shift+P`) — all documented in `/help`. The guarantees, caps and edge cases behind every bullet: **[feature reference](docs/features.md)**.

**Rooms**

- **Public rooms** — join by name (`#lobby`, `#general`…), up to 6 simultaneous, unread badges, leave/rejoin without dropping other connections.
- **Password-protected rooms** — the name only hashes to the same discovery id for peers sharing the password; chat is AES-GCM encrypted on top of the transport, and the password never persists.
- **Sealed rooms** — the share link finds the swarm, but the messages stay sealed under an out-of-band passphrase that never travels (typed at join, session-only). Sealed ≠ hidden: anyone with the link can see you're there — only the content is protected.
- **Room-mode transparency** — a persistent `Public`/`Private`/`Sealed` badge next to the room title (plus a one-line legend under the header), so a name-only link that silently joined the public branch is visible at a glance; a peer announcing itself from a different room mode is blocked and announced.
- **QR invites** — scan-to-join links that encode exactly the share link and never the password.
- **Markdown & mentions** — a safe subset (bold, italic, code, http/https links); raw HTML is escaped. Mentions can raise desktop notifications.
- **Presence** — live peer list with 🟢/🟡/🔴/⚪ latency dots, typing indicators, join/leave lines, ✓/✓✓ receipts, and a per-peer actions panel (direct message, call, copy fingerprint, mute).
- **Micro-outage resilience** — a Wi-Fi ↔ 4G switch while the tab stays open recovers silently ("Reconnecting…", no modal), with bounded resend of unconfirmed messages and DMs that queue until the peer is back.

**Direct messages**

- **E2EE DMs** — identity-bound key agreement (session-ephemeral ECDH plus identity×ephemeral terms) + AES-256-GCM per peer; recorded history becomes undecryptable when the session ends, and both sides can compare fingerprints out-of-band (TOFU) — a copied public key cannot impersonate anyone.
- **QR verification** — the two-pane ritual: each side shows its contact QR and scans the other's, in person; a canonical match marks the pin verified; frames are decoded entirely on-device.
- **DM acceptance gate (opt-in)** — "Only verified & accepted contacts": a stranger's first room-backed DM is dropped whole and silently, while senders get an honest composer block naming the real ways in; every message that traveled sealed carries a per-row lock badge.
- **Trackerless DMs** — no relay reachable? Exchange two signed copy/paste invite blobs and still get the same E2EE 1:1 channel, with zero infrastructure.
- **Global DMs (opt-in, off by default)** — knock a peer by fingerprint over a dedicated signaling swarm; consent cards, muting, and no contact store.

**Calls**

- **Voice & video calls** — consent-first 1:1 calls over the existing peer connections (room-backed and global DMs), with screen sharing and in-call camera/microphone switching; an **adaptive quality ladder** keeps the call fluent — video drops before audio — and nothing about a call is ever recorded or persisted.

**Ephemeral & consent**

- **Self-destructing messages** — per-message TTLs of 30 s / 5 min / 1 h, enforced in memory by every peer.
- **Opt-in history gossip** — a late joiner may ask the room for its last 50 messages; peers answer only if they opted in; nothing is persisted.
- **P2P file & image transfer** — up to 20 MB per file, consent-first (no auto-download ever), E2EE whenever the conversation is, inline images, with the SHA-256 content hash shown before you accept and verified on completion.
- **Voice notes** — recorded on a tap and sent through the same consent-first file pipeline (5-minute cap, preview before send, nothing stored).
- **Shared drawing board** — a live, memory-only collaborative canvas toggled from the composer in any room or DM (fixed 10000 × 7000 geometry, 12 colors, 4 sizes, pen/eraser, author-scoped undo/clear, PNG export, late-join catch-up).
- **Transcript export** — download what you see (Markdown or JSON) from any room or DM header; it reads only the in-memory feed — expired messages are simply absent — and nothing is saved until you choose to download.

**Input & polish**

- **Slash commands** — `/nick` `/room` `/dm` `/me` `/topic` `/rooms` `/clear` `/leave` `/help`, with inline autocomplete; unknown verbs are never sent.
- **Chat replies** — quote any message; the quoted line rides the payload (so it survives feed trimming), renders verbatim, and old builds ignore it safely.
- **Emoji reactions** — seven whitelisted reactions aggregated under the bubble; cosmetic, never persisted.
- **Relay picker at first run** — a collapsed "Relays" disclosure on the home screen: keep the bundled defaults or pick your own discovery relays before the first connection exists (catalog checkboxes or hand-added `wss://` URLs, up to 5).
- **Setup QR** — share your network setup, not your secrets: from a room's QR dialog, the "Configure QR" button switches the same dialog to a generator that packs your relays, credential-free ICE servers and the auto-join preference (plus an optional room name) into a static `#setup=` link or QR. It never carries secrets — room passwords and TURN credentials never enter a link — and opening one never changes settings silently: scanning discloses exactly what it would change and writes nothing until confirmed. PNG download + native share; origin-locked to the deployment — a printed code stops working if the domain moves.
- **Direct mode** — park every relay socket mid-session: established conversations keep flowing peer-to-peer (relays are signaling only), and your announcements stop leaking to the public relays.
- **Stats HUD (opt-in)** — a collapsible chip reporting the session live: relay rows, peers with per-peer path and latency, message/file/call counters, wire bytes, uptime — counts and sizes only, never message content, memory-only.
- **Privacy controls** — mute by fingerprint, panic wipe, identity regeneration, transport-identity reset; only five `gritos:*` keys ever touch `localStorage`.
- **About tab** — the principles, the honest limits, and every library the bundle ships with its license notice, inside Settings; the standalone notice file ships next to the app.
- **Installable PWA** — offline app shell, exact connection states, an explicit "new version available" toast, and the build stamp in the corner.
- **Languages** — Gritos speaks English, Spanish and Portuguese (issues #119 and #393). On first boot the UI follows your browser — a `navigator.language` starting with `es` gets Spanish, one starting with `pt` gets Portuguese, anything else English — and the explicit choice, `Settings → Appearance → Language` or the corner picker on the onboarding screen (both offer Auto, English, Español and Português), persists in `gritos:settings` and wins on later boots. Switching is instant: every visible string, aria-label and `<html lang>` updates without a reload, desktop notifications follow the locale at fire time. Protocol grammar stays English in all three locales.

## Architecture

1. **Discover** — [Trystero](https://github.com/dmotz/trystero) (nostr strategy, exact-pinned) introduces peers through public Nostr relays (NIP-01) over `wss:`. Only the handshake touches a relay — the room name is hashed to an opaque id first.
2. **Connect** — application traffic flows over direct WebRTC data channels, DTLS-encrypted by the browser. Each room is a full mesh, comfortable up to ~15 peers.
3. **Encrypt** — password rooms derive keys with PBKDF2-SHA-256 (600k iterations); DMs use the identity-bound agreement + AES-256-GCM. All cryptography is the native Web Crypto API — no hand-rolled primitives, no crypto dependencies.
4. **Persist (almost) nothing** — room passwords and all message content stay memory-only. The whole on-disk footprint is five `gritos:*` settings keys in `localStorage` plus an IndexedDB vault wrapping the private key, encrypted at rest.

The stack: React 19 + TypeScript (strict), Zustand in-memory stores, Tailwind CSS 4, Vite — one static bundle. Source map and the architectural rules (e.g. Trystero may only be imported from the `roomManager` seam): **[docs/architecture.md](docs/architecture.md)**.

## Security

- **What protects messages**: DTLS on every channel; password and sealed rooms add AES-GCM payload encryption (PBKDF2-SHA-256, 600k iterations); DMs are end-to-end encrypted with authenticated headers — `id`, `ts`, `ttl`, `to` and `nick` cannot be rewritten in flight.
- **What is exposed, stated plainly**: public relays see your IP address and join timing (never room names or content — discovery ids are hashed, PBKDF2-backed in password rooms); room peers see your IP too (inherent to WebRTC); the v1 control plane (receipts, typing, reactions) is unauthenticated by design; sealed ≠ hidden.
- **Post-quantum**: the symmetric layer (AES-256-GCM, SHA-256, HKDF) is already quantum-safe, and password rooms use no public-key crypto; the DM key agreement is the one classical-only gap — recorded sessions stay decryptable to a future quantum adversary (_harvest now, decrypt later_), and the hybrid ML-KEM fix is specified but blocked. **[Post-quantum status](docs/post-quantum.md)**.

Deep dives: [security model](docs/security.md) (encryption, threat-model notes, supply chain, the public relay notice) · vulnerability reporting: [SECURITY.md](SECURITY.md).

## Limitations

The model trades server conveniences for independence:

- Full mesh: comfortable to ~15 peers per room, degrading beyond ~20.
- Discovery needs public Nostr relays (your own can be configured); symmetric NAT may need your own TURN server.
- No offline delivery, no push, no global message ordering; nicknames are not unique.
- DMs are not post-quantum: the hybrid fix is specified but blocked — see [post-quantum status](docs/post-quantum.md).

The full list, with the reasoning behind each trade-off: **[docs/limitations.md](docs/limitations.md)**.

## Getting started

```bash
npm install
cp .env.example .env   # required: VITE_TRYSTERO_APP_ID — see docs/installation.md
npm run dev            # start the dev server
```

Open two browser tabs, pick a nickname, and you are two peers.

<p align="center">
  <img src="docs/img/onboarding.png" alt="The gritos onboarding screen: nickname, room configuration (Public / Private / Sealed), relay defaults and a live summary" width="560" />
</p>

Requires Node.js ≥ 26 and npm ≥ 11; any evergreen browser over **HTTPS or localhost**. Requirements, the script table, the appId configuration and troubleshooting: **[docs/installation.md](docs/installation.md)**.

## Testing

`npm test` runs the Vitest suite (~225 suites: crypto, protocol, UI, the SDK packages, build output, i18n and the documentation guards). Conventions, the SDK verification suite and coverage: **[docs/testing.md](docs/testing.md)**.

## Deployment & releases

The build is a plain static site: serve `dist/` over **HTTPS** from any host — the relative base works at a domain root or a project subpath. Host recipes and security headers: **[docs/deployment.md](docs/deployment.md)**. For this repository, deployment to https://juliangt.github.io/gritos/ and every release are pipeline-operated: one dispatch of the **Release** workflow bumps the version, merges `develop → main`, tags, publishes and deploys, gating on the full test suite at every step — the runbook (including rollback and hotfixes): **[docs/release.md](docs/release.md)**.

## Documentation

| Document                                          | What it covers                                            |
| ------------------------------------------------- | --------------------------------------------------------- |
| [Feature reference](docs/features.md)             | Every feature with its guarantees                          |
| [SDK guide](docs/sdk.md)                          | The embeddable SDK: quickstart, packages, API reference    |
| [SDK security](docs/sdk-security.md)              | CSP, SRI, iframe sandbox, WebRTC/Tor/relay disclosures     |
| [Zero-trace mode](docs/zero-trace.md)             | The ephemeral `persistence: 'none'` boundary               |
| [Architecture](docs/architecture.md)              | Discovery, stack and module layout                         |
| [Security model](docs/security.md)                | Encryption, threat-model notes, supply chain, relay notice |
| [Post-quantum status](docs/post-quantum.md)       | What is quantum-safe, the DM gap, the hybrid plan          |
| [Installation](docs/installation.md)              | Requirements, setup, scripts, the appId                    |
| [Testing](docs/testing.md)                        | The Vitest suite and its conventions                       |
| [Deployment](docs/deployment.md)                  | Static hosting recipes                                     |
| [Releases](docs/release.md)                       | The release pipeline, rollback and hotfixes                |
| [Limitations](docs/limitations.md)                | The accepted trade-offs                                    |
| [Specification](docs/spec.md)                     | The functional and technical specification                 |
| [Development plan](docs/plan.md)                  | Milestones and the phase plan                              |
| [QA checklist](docs/qa-checklist.md)              | The manual QA matrix                                       |
| [Relay runbook](docs/runbook-trackers.md)         | Relay health, recovery and the default pool                |

Vulnerability reporting: [SECURITY.md](SECURITY.md).

## License

Gritos is released under the [MIT License](LICENSE).
