# Security model

What protects your messages, what gritos deliberately does not protect against, and the third-party infrastructure it depends on. For reporting vulnerabilities see [SECURITY.md](../SECURITY.md); the formal threat model is [spec §9.5](spec.md). The known trade-offs are summarized in [limitations.md](limitations.md).

## Transport and encryption

Room chat rides on WebRTC's DTLS transport; password rooms and DMs add payload encryption with the native Web Crypto API (PBKDF2-SHA-256 600k iterations for room keys; for DMs, session-ephemeral ECDH P-256 with a dual-salt HKDF binding the identity and session fingerprints — info `gritos/dm/v2` — and AES-256-GCM over `v: 2` DM envelopes, issue #93: the ephemeral private key exists only for the app session, so captured DM traffic stops being decryptable once it ends — a claim about classical adversaries only: the ephemeral public keys are announced in the clear, so an adversary with a cryptographically relevant quantum computer decrypts every recorded session; the posture inventory and the mitigation (issue #137) are spec §9.6). Peers on older builds show an explicit unavailable state in the DM composer instead of silently losing messages; mixed-version DM envelopes are dropped until builds converge. Trackerless manual DMs (issue #97) reuse exactly this machinery: the copy/paste invite blobs carry only public keys, the fingerprint and the SDP — never message data — and their authenticity is not guaranteed by the transport, so the out-of-band fingerprint comparison stays the trust anchor (the wizard warns that an invitation may contain network information); manual-peer TOFU pins ride the same `gritos:tofu` map under reserved `manual:` keys (no sixth `localStorage` key, same panic wipe). The opt-in global DM channel (issue #105) widens the exposure honestly rather than hiding it: joining the swarm makes your IP, identity fingerprint and nickname visible to every opted-in peer — the default-off toggle is the documented mitigation (spec §9.5) — a knock reveals the knocker's interest in the target fingerprint, and the swarm never carries message content, only presence, knocks and key announces, with the resulting DM encrypted exactly as above. The private key is **encrypted at rest** (issue #24): it is AES-GCM-wrapped with a non-extractable key held in IndexedDB, so `gritos:identity` never contains plaintext key material — where IndexedDB is unavailable the app degrades to the old plaintext-at-rest behavior rather than breaking. Room passwords and all message content stay memory-only. The bundle ships a strict CSP (`script-src 'self'` + a hash for the inline frame-bust/theme bootstrap snippet); embedding the app in a frame is refused in-page by that bootstrap script, since a `<meta>` CSP cannot deliver `frame-ancestors` (issue #27). The offline service worker (issue #104) is same-origin by construction: it precaches and serves only the app's own shell assets, cross-origin traffic (the `wss:` relays first of all) passes through untouched and is never cached, and it adds no push channel — notifications remain tab-scoped (spec §11.5). There is no server, so there is no server-side trust to audit. Being direct P2P also means room peers can see your IP address (inherent to WebRTC; disclosed in the onboarding and the Privacy tab). Residual risk, stated plainly: a fully compromised same-origin context (malicious extension with host permissions, malware on the device) can still reach both stores and abuse the key — the wrapping only raises the bar against naive `localStorage` dumps. Finally, the v1 control plane is unauthenticated by design (issue #36, accepted in the spec threat model, §9.5): any peer can forge delivery receipts (✓✓), typing indicators, join/leave system lines and latency pongs, or flood chat to spam unread badges and mention notifications — inherent to a trustless mesh; v1 ships only cosmetic caps (per-peer system-line rate limit, implausible-RTT discard/clamp) plus a user-facing local mute by fingerprint (issue #95: hides an abusive peer's room chat, DMs, typing and system lines; local-only, wiped by the panic button; a peer can still evade it by rotating their identity key, which the TOFU pin surfaces).

## Persistent transport identity (issue #142)

Since `@trystero-p2p/nostr@0.27` (which gritos pins with the `identity: 'local'` room option) the transport library persists a **device signing keypair — ECDSA P-256 — in the browser's IndexedDB** (Trystero's own `trystero_identity_v1` database, one record keyed by the normalized app id) and derives a stable `userId` from it: every room and swarm handshake is signed with that key, so peers can attribute the same transport identity to this device across reloads and tabs — reconnecting no longer looks like a brand-new device. The per-connection WebRTC endpoint ids (`peerId`) stay ephemeral — one per room or swarm join per page load.

**What is stored**: the signing keypair and nothing else — the private key (held as a non-extractable `CryptoKey`), its public JWK and the derived `userId`. The record contains **no profile data**: no nickname, no messages, no contact list, no room names, no IP address. It never leaves the browser; what peers see is the derived public `userId` plus the handshake signatures that prove continuity. Where IndexedDB does not exist, 0.27 degrades to a per-page-load ephemeral transport identity instead of breaking (the same honest degradation as the issue #24 vault). This keypair is also **not the app's own cryptographic identity**: the 128-bit fingerprint displayed in the UI belongs to a separate ECDH keypair whose private half is AES-GCM-wrapped in `gritos:identity` (issue #24); nothing below touches it.

**Why it exists**: the stable `userId` is unforgeable in 0.27's signed-handshake model — claiming this device's transport identity after a reload requires the persisted private key, so peers can tell "the same device came back" from an impostor claiming its id. That continuity is what keeps peer recognition (and the repeated-join picture in the feed) honest across reloads and tabs.

**What it does not protect against**: it is not anonymity — the whole point is a stable identifier that survives reloads, so it links this device's activity across rooms and sessions for peers and relays alike. It says nothing about message confidentiality (that is the DTLS + payload-encryption stack above). A fully compromised same-origin context (malicious extension with host permissions, malware on the device) can read, copy or use the key like any other site data — the same residual risk the at-rest storage notes carry — and anyone with access to the browser profile inherits the identity with it.

**Every removal path** (each makes the next join resolve a fresh keypair and a new `userId`; none affects past conversations, which stay end-to-end encrypted either way — erasing the key only stops peers from *recognizing* the device):

- **"Forget device transport identity"** (Settings → Privacy): the dedicated on-demand control. A confirming dialog, then the manager erases the keypair through Trystero's `clearUserIdentity(appId)`; a failure surfaces as an inline error (nothing is forgotten) instead of being swallowed.
- **"Regenerate identity"** (Settings → Privacy): regenerating now means becoming fully new on the wire — the confirmed action swaps the session ECDH keypair (new fingerprint, presence + keys re-announced) *and* erases the transport keypair in the same stroke; a partial failure (new identity active, old key not erased) is surfaced inline with the retry path.
- **The panic button** (Settings → Privacy, RF-08): the double-confirmed wipe erases the transport identity **before** reloading (a never-fail step: a failed erasure never blocks the wipe; the reload cannot race the IndexedDB delete), along with every `gritos:*` localStorage key and the issue #24 key vault.
- **The browser's site-data clearing** ("cookies and site data" for this origin): removes the IndexedDB keypair (with the key vault) like any other site data.

## Supply chain

Dependency versions are exact-pinned and `npm audit --audit-level=high` gates CI against the lockfile, with a scheduled weekly re-run (`.github/workflows/audit.yml`) and Dependabot opening weekly update PRs for npm and GitHub Actions. Because pins are exact, every upstream release of the transport library `@trystero-p2p/nostr` surfaces as its own reviewable Dependabot PR — that is the release tracking. The newest dependency, the QR encoder behind the invite codes (issue #100), is the same deal in miniature: `qrcode-generator@2.0.4`, MIT, zero transitive dependencies, consumed only for its matrix output (no runtime network).

## Public relay notice

Peer discovery and signaling ride **public Nostr relays** (NIP-01) operated by third parties. Your browser opens `wss://` WebSocket connections to these relays to find peers and exchange the initial connection handshake (SDP) for rooms you join; the **room name is hashed** before it is used for discovery (the room ids are opaque, SHA-256/PBKDF2-derived topic keys per spec §9.4), so relay operators observe only WebSocket transport metadata — your IP address and the timing of joins — and ephemeral events with opaque contents: never room names, passwords or message content. If all public relays are unreachable, existing connections keep working but no new peers can be discovered (the app surfaces this state and lets you configure alternative relays and your own STUN/TURN servers in Settings → Network; see the [tracker runbook](runbook-trackers.md)). If this threat model does not suit you, run your own relay and set it in the network settings.

**The effective default list** (issue #51/#132): with the default settings (`trackers: []`) the app passes no relay list to Trystero, so the relays baked into the pinned library release are the ones actually in effect. For `@trystero-p2p/nostr@0.27.0` that is exactly these 30:

- `wss://bucket.coracle.social`
- `wss://fanfares.nostr1.com`
- `wss://no.str.cr`
- `wss://nostr-01.yakihonne.com`
- `wss://nostr-pub.wellorder.net`
- `wss://nostr.azzamo.net`
- `wss://nostr.chaima.info`
- `wss://nostr.data.haus`
- `wss://nostr.hifish.org`
- `wss://nostr.liberty.fans`
- `wss://nostr.overmind.lol`
- `wss://nostr.sathoarder.com`
- `wss://nostrelay.circum.space`
- `wss://relay.angor.io`
- `wss://relay.ditto.pub`
- `wss://relay.dwadziesciajeden.pl`
- `wss://relay.fundstr.me`
- `wss://relay.guggero.org`
- `wss://relay.masize.com`
- `wss://relay.minibolt.info`
- `wss://relay.mostro.network`
- `wss://relay.nostr.com`
- `wss://relay.nostr.net`
- `wss://relay.nostrhub.fr`
- `wss://relay.notoshi.win`
- `wss://relay.primal.net`
- `wss://relay.snort.social`
- `wss://relay.wavlake.com`
- `wss://soloco.nl`
- `wss://yabu.me`

We deliberately **do not ship a curated replacement list**: the dependency is exact-pinned, so this list is deterministic per release and cannot drift underneath you; anything we curated would be the same class of third-party community relays — duplicated upstream maintenance, just as free to silently rot; and upstream's defaults are the set the library is tested against. Every library bump surfaces as its own reviewable Dependabot PR, which is the natural checkpoint to re-verify the list above (re-derive it from `defaultRelayUrls` in `node_modules/@trystero-p2p/nostr/dist/index.mjs`). If these relays decay, the tracker-error banner and the [tracker runbook](runbook-trackers.md) cover the recovery path: add your own `wss://` relays in Settings → Network (an empty list restores these defaults).
