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

[Quickstart](#quickstart) · [Features](#features) · [How it works](#how-it-works) · [Post-quantum status](#post-quantum-status) · [Deploy](#deployment) · [Docs](#documentation)

</div>

## Why gritos?

Every mainstream chat needs a server that sees everything: accounts, history, metadata. **Gritos needs none of it** — the static bundle is the whole app, and the peers _are_ the network.

- 🛰️ **Zero infrastructure** — host a static bundle anywhere; discovery rides public Nostr relays, conversation flows browser-to-browser.
- 🔒 **Encrypted where it matters** — DTLS transport, plus Web Crypto payload encryption for password rooms and direct messages, with session-ephemeral DM keys.
- 💨 **Ephemeral by design** — messages exist only in RAM. Nothing to leak, sell or subpoena.
- 🕵️ **No accounts** — identity is a locally generated keypair plus a nickname; your 128-bit fingerprint is your name.
- 📲 **Installable** — a PWA that launches in its own window, boots its shell offline, and reports its connection status honestly.

## Features

A keyboard-first, two-pane chat — quick switcher (`Ctrl/Cmd+K`), room cycling (`Alt+↑`/`Alt+↓`) and a collapsible sidebar (`Ctrl/Cmd+B`), all documented in `/help` — with multiple rooms, live presence, Markdown, typing indicators, ✓/✓✓ receipts, light/dark themes and a mobile drawer layout.

**Rooms**

- **Public rooms** — join by name (`#lobby`, `#general`…), up to 6 simultaneous, unread badges, leave/rejoin without dropping other connections.
- **Password-protected rooms** — the name only hashes to the same discovery id for peers sharing the password; chat is AES-GCM encrypted on top of the transport, and the password never persists.
- **Sealed rooms** — the share link finds the swarm, but the messages stay sealed under an out-of-band passphrase that never travels (typed at join, session-only). Sealed ≠ hidden: anyone with the link can see you're there — only the content is protected.
- **QR invites** — scan-to-join links that encode exactly the share link and never the password.
- **Markdown & mentions** — a safe subset (bold, italic, code, http/https links); raw HTML is escaped. Mentions can raise desktop notifications.
- **Presence** — live peer list with 🟢/🟡/🔴/⚪ latency dots, typing indicators, join/leave lines, ✓/✓✓ receipts.
- **Micro-outage resilience** — a Wi-Fi ↔ 4G switch while the tab stays open recovers silently ("Reconnecting…", no modal), with bounded resend of unconfirmed messages and DMs that queue until the peer is back; direct mode and manual-invite DMs stay manual by design.

**Direct messages**

- **E2EE DMs** — identity-bound key agreement (session-ephemeral ECDH plus identity×ephemeral terms) + AES-256-GCM per peer; both sides can compare fingerprints out-of-band (TOFU), and a copied public key cannot impersonate anyone.
- **Trackerless DMs** — no relay reachable? Exchange two copy/paste invite blobs and still get the same E2EE 1:1 channel, with zero infrastructure.
- **Global DMs (opt-in, off by default)** — knock a peer by fingerprint over a dedicated signaling swarm; consent cards, muting, and no contact store.
- **Voice & video calls** — consent-first 1:1 calls over the existing peer connections (room-backed and global DMs); an adaptive quality ladder keeps the call fluent — video drops before audio — and nothing about a call is ever recorded or persisted.

**Ephemeral & consent**

- **Self-destructing messages** — per-message TTLs of 30 s / 5 min / 1 h, enforced in memory by every peer.
- **Opt-in history gossip** — a late joiner may ask the room for its last 50 messages; peers answer only if they opted in; nothing is persisted.
- **P2P file & image transfer** — up to 20 MB per file, consent-first (no auto-download ever), E2EE whenever the conversation is, inline images, with the SHA-256 content hash (shown before you accept, verified on completion).
- **Shared drawing board** — a live, memory-only collaborative canvas toggled from the composer in any room or DM (fixed 10000 × 7000 geometry, 12 colors, 4 sizes, pen/eraser, author-scoped undo/clear, late-join catch-up on open).
- **Transcript export** — download what you see (Markdown or JSON) from any room or DM header; it reads only the in-memory feed — expired messages are simply absent — and nothing is saved until you choose to download.

**Input & polish**

- **Slash commands** — `/nick` `/room` `/dm` `/me` `/rooms` `/clear` `/leave` `/help`, with inline autocomplete; unknown verbs are never sent.
- **Emoji reactions** — seven whitelisted reactions aggregated under the bubble; cosmetic, never persisted.
- **Relay picker at first run** — a collapsed "Relays" disclosure on the home screen: keep the bundled defaults or pick your own discovery relays before the first connection exists (catalog checkboxes or hand-added `wss://` URLs, up to 5); a chosen list replaces the defaults and persists instantly.
- **Setup QR** — share your network setup, not your secrets: from a room's QR dialog, the "Configure QR" button switches the same dialog to a generator that packs your relays, credential-free ICE servers and the auto-join preference (plus an optional room name) into a static `#setup=` link or QR that preloads another device's first visit. Scanning discloses exactly what it would change and writes nothing until confirmed; room passwords and TURN credentials never enter a link; PNG download + native share; origin-locked to the deployment — a printed code stops working if the domain moves.
- **Stats HUD (opt-in)** — flip "Statistics" in Settings → General and a collapsible chip reports the session live: relay rows, peers with per-peer path and latency, message/file counters, wire bytes ("reset on reconnect" after a peer reconnects) and uptime — counts and sizes only, never message content, and memory-only: a reload zeroes it.
- **Privacy controls** — mute by fingerprint, panic wipe, identity regeneration, transport-identity reset; only five `gritos:*` keys ever touch `localStorage`.
- **About tab** — what gritos is and what it is not: the principles, the honest limits, and every library the bundle ships with its license notice (MIT, plus the Apache-2.0 QR scanner), inside Settings; the standalone notice file ships next to the app.
- **Installable PWA** — offline app shell, exact connection states, explicit "new version available" toast.

Every guarantee, cap and edge case is spelled out in the **[feature reference](docs/features.md)**.

## Language

Gritos speaks English, Spanish and Portuguese (issues #119 and #393). On first boot the UI follows your browser — a `navigator.language` starting with `es` gets Spanish, one starting with `pt` gets Portuguese, anything else English — and the choice, `Settings → Appearance → Language` or the corner picker on the onboarding screen (both offer Auto, English, Español and Português), persists in `gritos:settings` and wins over the browser on later boots. Switching is instant: every visible string, aria-label and `<html lang>` updates without a reload, and desktop notifications follow the locale at fire time. Protocol grammar stays English in all three locales — the slash verbs (`/nick`, `/room`…) and their usage strings are documented grammar, not prose.

## How it works

1. **Discover** — [Trystero](https://github.com/dmotz/trystero) (nostr strategy, exact-pinned) introduces peers through public Nostr relays (NIP-01) over `wss:`. Only the handshake touches a relay — the room name is hashed to an opaque id first.
2. **Connect** — application traffic flows over direct WebRTC data channels, DTLS-encrypted by the browser. Each room is a full mesh, comfortable up to ~15 peers.
3. **Encrypt** — password rooms derive keys with PBKDF2-SHA-256 (600k iterations); DMs use an identity-bound key agreement (session-ephemeral ECDH P-256 plus identity×ephemeral terms) + AES-256-GCM, so recorded DM history becomes undecryptable when the session ends (against classical adversaries — the [post-quantum status](#post-quantum-status) section below documents the gap and its pending fix).
4. **Persist (almost) nothing** — room passwords and all message content stay memory-only. The whole on-disk footprint is five `gritos:*` settings keys in `localStorage` plus an IndexedDB vault wrapping the private key, encrypted at rest — and if browser storage ever failed at save time, the Privacy tab says so until the key is re-encrypted automatically on the next start (issue #155). The transport identity is ephemeral (issue #154): no device signing key is persisted, the panic wipe clears any record an older build left behind, and Settings → Privacy offers a confirm-guarded "Reset transport identity" control — details in the [security model](docs/security.md#transport-identity-issues-142-154).

Deep dives: [architecture](docs/architecture.md) · [security model](docs/security.md) · [public relay notice](docs/security.md#public-relay-notice) · [limitations](docs/limitations.md)

## Post-quantum status

Most of the stack is already quantum-safe: AES-256-GCM, SHA-256, HKDF and the at-rest vault keep ≥ 128 bits of margin even against Grover, and password rooms use no public-key cryptography at all. The one open gap is the **DM key agreement** (spec §9.2): its identity-bound session-ephemeral ECDH P-256 (v3 — ephemeral×ephemeral plus identity×ephemeral terms, issue #138) gives forward secrecy against classical adversaries only — every term is ECDH and the ephemeral _public_ keys are announced unencrypted, so a future cryptographically relevant quantum computer recomputes every term from recorded traffic alone and decrypts **every** recorded DM session (the _harvest now, decrypt later_ class, issue #136; the posture inventory is spec §9.6). No such computer exists today, and the ephemeral-by-design model narrows the exposure; the [security model](docs/security.md) and [limitations](docs/limitations.md) carry the accepted-risk notes in the meantime.

**Pending: the hybrid post-quantum DM key agreement (issue #137).** The plan is to derive DM keys from ML-KEM (FIPS 203) **plus** the existing identity-bound ECDH agreement — hybrid, so the result is never weaker than today's v3 and holds as long as either component does. The change is contained (no fingerprint change, no TOFU migration, nothing new persisted) but the issue is **blocked**:

| Blocker                          | State                                                                                                                                          | Unblocked when                                                              |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Native WebCrypto KEM in browsers | `SubtleCrypto.encapsulateKey`/`decapsulateKey`: Chrome 155+ only; Firefox ships it in preview only, Safari not at all (no iOS browser either)  | Firefox and Safari ship it in stable — or a JS fallback is chosen           |
| The WebCrypto KEM API is a draft | A WICG Draft Community Group Report, off the W3C Standards Track; the FIPS 203 wire bytes are final, only the calling code could need adapting | The API reaches the W3C Web Crypto track — or the draft is feature-detected |
| ~~Test runtime without a KEM~~   | ✅ Resolved (issue #143): Node 26 ships the hybrid KEMs; ML-KEM-768 encapsulate/decapsulate round-trips in the test runtime                    | —                                                                           |

Until it lands, nothing more is promised: this section and spec §9.6 are the statement of record.

## Quickstart

```bash
npm install
cp .env.example .env   # required: VITE_TRYSTERO_APP_ID — see Configuration
npm run dev            # start the dev server
```

Open two browser tabs, pick a nickname, and you are two peers.

```bash
npm run build    # type-check and emit the static bundle to dist/
npm run preview  # serve the production build locally
npm test         # run the Vitest suite
```

Requires Node.js ≥ 26 and npm ≥ 11 (an `.nvmrc` pins the version for `nvm use`). Browsers must support Web Crypto, WebRTC and (optionally) notifications — i.e. any evergreen browser over **HTTPS or localhost** (secure context).

| Script            | What it does                                               |
| ----------------- | ---------------------------------------------------------- |
| `npm run dev`     | Vite dev server with hot reload (CSP meta stripped in dev) |
| `npm run build`   | `tsc -b` (strict type-check) + `vite build` → `dist/`      |
| `npm run preview` | Serves the production build from `dist/`                   |
| `npm test`        | Runs the Vitest suite (`vitest run`)                       |
| `npm run lint`    | ESLint (flat config, typescript-eslint + react plugins)    |
| `npm run format`  | Prettier over the repository                               |

## Branching & releases

Feature branches target **`develop`** (the default branch); **`main`** mirrors production and only ever receives release merges. Releases are cut by the **Release** workflow (`.github/workflows/release.yml`): one dispatch bumps the version, merges `develop → main`, tags, publishes the GitHub Release and deploys the new tag to Pages automatically — gates on the full test suite at every step. The full runbook (including rollback, hotfixes and the agent-operated flow any coding agent can execute): **[docs/release.md](docs/release.md)**.

## Configuration

| Variable               | Default in `.env.example`                         | What it does                                                              |
| ---------------------- | ------------------------------------------------- | ------------------------------------------------------------------------- |
| `VITE_TRYSTERO_APP_ID` | `bebf21e4-20ea-4626-9e88-f450626b6b8e/gritos-dev` | Trystero **appId** — the peer-discovery namespace (issue #90, spec §9.4). |

The appId is the namespace Trystero uses to introduce peers: **only builds sharing the same appId can discover each other** — different appIds are fully isolated swarms. Set it in `.env` (git-ignored; `.env.example` is the committed template) or in your host's build environment. It is build-time only: Vite inlines it during `vite build`, and a build without it refuses to join rooms with a clear error rather than silently forking the swarm.

## Deployment

The build is a plain static site: serve `dist/` over **HTTPS** from any host — GitHub Pages, Netlify, nginx, you name it. The relative base means the same build works at a domain root or a project subpath; a service worker ships an offline shell and the strict CSP ships inside `index.html`.

Host recipes, recommended security headers and the iOS caveat: **[docs/deployment.md](docs/deployment.md)**.

For this repository, deployment to https://juliangt.github.io/gritos/ is automated by the **Deploy to GitHub Pages** workflow (`.github/workflows/deploy-pages.yml`): it ships an explicit `vX.Y.Z` tag (never a branch) — dispatched by hand it deploys the newest tag (or the `tag` input's tag, the rollback path), and the **Release** workflow (`release.yml`) invokes it with the exact tag it just cut as the final step of a release (issue #361). Each run gates on the full test suite, builds with the `VITE_TRYSTERO_APP_ID` repository variable, publishes the site and serves `badges/tests.json` with the deployed build's passed-test count — the JSON behind the README "Tests" badge. Releases are cut from `develop`; the runbook is **[docs/release.md](docs/release.md)**. One-time prerequisites: Settings → Pages → Source "GitHub Actions", and the `VITE_TRYSTERO_APP_ID` repository variable (Settings → Secrets and variables → Actions → Variables).

## Limitations

The model trades server conveniences for independence:

- Full mesh: comfortable to ~15 peers per room, degrading beyond ~20.
- Discovery needs public Nostr relays (your own can be configured); symmetric NAT may need your own TURN server.
- No offline delivery, no push, no global message ordering; nicknames are not unique.
- DMs are not post-quantum: recorded DM sessions stay decryptable to a future quantum adversary (_harvest now, decrypt later_); the hybrid fix is specified but blocked — see [Post-quantum status](#post-quantum-status).

The full list, with the reasoning behind each trade-off: **[docs/limitations.md](docs/limitations.md)**.

## Documentation

- [Feature reference](docs/features.md) — every feature with its guarantees.
- [Architecture](docs/architecture.md) — discovery, stack and module layout.
- [Security model](docs/security.md) — encryption, threat-model notes, supply chain and the public relay notice. Vulnerability reporting: [SECURITY.md](SECURITY.md).
- [Deployment](docs/deployment.md) — static hosting recipes.
- [Limitations](docs/limitations.md) — the accepted trade-offs.
- [Specification](docs/spec.md) · [Development plan](docs/plan.md) · [QA checklist](docs/qa-checklist.md) · [Relay runbook](docs/runbook-trackers.md)

## License

Gritos is released under the [MIT License](LICENSE).
