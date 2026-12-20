# SDK embed security guide (issue #440)

For the teams embedding `@gritos/widget` — news sites, NGOs, mental-health lines, Web3 platforms, schools — and for their security reviewers. What the embeddable widget requires from your page (CSP, SRI), which isolation model to pick (Shadow DOM vs. a sandboxed iframe), and the honest threat-model disclosures: what a Gritos embed protects, and what it deliberately does not. Companion documents: the [security model](security.md) of the app, the [zero-trace note](zero-trace.md) behind the ephemeral default, and [SECURITY.md](../SECURITY.md) for reporting vulnerabilities.

**This document describes technical posture only. Nothing here is legal advice** — COPPA/GDPR/HIPAA duties attach to the deployer and depend on your jurisdiction, your users and your data flows; take the §10 inventory to counsel, not this file's word for it.

Every enforceable claim in this guide is pinned by a standing test (cited inline; the full checklist is §11), so the written guarantees cannot silently drift from the shipped code.

## 1. Two embedding models: Shadow DOM (default) vs. a sandboxed iframe

`<gritos-chat>` renders inside an **open Shadow Root** (`src/widget/index.ts`, `connectedCallback`): style isolation runs both ways — no host rule reaches the widget, no widget rule reaches the host — and the element runs in YOUR page's JS realm, same origin. The default embed is therefore one `<script>` tag and zero extra infrastructure. What Shadow DOM does **not** give you is origin isolation: the widget's code executes with your page's authority — its cookies, its storage access, its CSP, its DOM.

When the host page is itself untrusted (third-party scripts on a news site, a wallet UI with deep privileges), serve the widget from a **different origin inside a sandboxed iframe** and talk to it only through the validated `postMessage` bridge of §2. Then a compromise of the widget bundle stops at the iframe's origin instead of inheriting the page's.

| | Shadow DOM (default) | Sandboxed iframe (+ bridge) |
| --- | --- | --- |
| Origin isolation | None — runs in the host realm | Strong — separate origin; `sandbox` without `allow-same-origin` denies it storage/document access to the host origin |
| If the widget bundle is compromised | Attacker holds the host page | Attacker holds only the chat iframe |
| Style isolation | Both ways (Shadow DOM) | Total (separate document) |
| CSP | Shared with the host page (§3) | The child document carries its own policy |
| Script on the host page | One `<script>` tag, nothing inline | The iframe element; commands ride `postMessage` |
| API between host and chat | Direct (element properties, events) | Only the validated bridge frames (§2) |
| Complexity | Minimal | A second deployment origin + the bridge |

Recommendation in one line: **default to Shadow DOM; pick the iframe mode when the host page is not trustworthy or policy demands origin separation.**

## 2. The sandboxed iframe bridge

The bridge is the official, tested pattern for the iframe mode. Its normative implementation lives in `src/sdkBridge/` — four small modules, dependency-free, deliberately shipped OUTSIDE every package build (zero IIFE budget impact, zero new API surface for embeds that do not need it):

- `src/sdkBridge/origins.ts` — the origin allow-list. Entries must be exact `scheme://host[:port]` origins; the wildcard `"*"` and any non-origin junk **throw at construction**. A bridge cannot be misconfigured into broadcast mode; it fails loudly instead.
- `src/sdkBridge/protocol.ts` — the frame schema. Every frame carries the tag `gritos/iframe-bridge/v1` and a direction marker; envelopes have an EXACT key set (unknown keys are rejected, never ignored); every string field is length-capped; the chat-text cap is the engine's own `MAX_PLAINTEXT_LENGTH` (4000 chars); the whole serialized frame is capped at 16 384 chars and rejected before deep inspection.
- `src/sdkBridge/host.ts` — the host page's end. An inbound frame is processed only if (1) `event.origin` exactly matches the allow-list, (2) `event.source` IS this iframe's `contentWindow` (origin alone does not identify the sender — a second window from the same allowed origin must not impersonate the chat), and (3) the payload parses. Outbound frames post to the single verified origin as `targetOrigin` — before any verified inbound frame there is no known peer and `send()`/`leave()` **throw** rather than post to `"*"`.
- `src/sdkBridge/iframe.ts` — the widget document's end. Commands (`send`, `leave`) are accepted only from allow-listed origins with valid schemas; widget events are projected **field by field** into capped, typed shapes (raw detail objects never ride the wire) and every outbound frame is re-validated through the parser before `postMessage`, only ever to an allow-listed origin. With a single configured host origin, the `ready` frame goes out immediately to it; with several, outbound frames are withheld (dropped, never broadcast) until the first verified command fixes the peer.

Rejection paths are unit-tested on both ends — spoofed origins, same-origin source impostors, malformed and oversized payloads, wildcard configurations, and the outbound wire itself (the exact `postMessage` arguments, asserting `"*"` never appears): `tests/sdkBridgeProtocol.test.ts` and `tests/sdkBridgeSecurity.test.ts`. A runnable two-page demo lives at `examples/iframe-bridge.html` (host) and `examples/iframe-chat.html` (the sandboxed child).

**Sandbox attribute guidance** (the iframe element on the host page): start from `sandbox="allow-scripts allow-forms allow-popups"`. Each grant exists because a widget feature needs it — `allow-scripts` (the widget is JS), `allow-forms` (the private/sealed passphrase gate is a `<form>`, and a sandbox without `allow-forms` silently breaks it), `allow-popups` (markdown links open with `target="_blank" rel="noopener noreferrer"`). Do **not** grant `allow-same-origin`: with it, a sandboxed document can remove its own sandbox. If you enable the `files` feature, add `allow-downloads` (completed transfers become `blob:` download links). The child document must be served from an origin DIFFERENT from the host's — same-origin iframes make the whole exercise decorative.

Harden the child document itself: serve it with the §3 policy plus `frame-ancestors https://your-host.example`, so only your page may frame the chat.

## 3. CSP reference

The widget path requires no `unsafe-eval` and no inline script. What it does require, directive by directive, for a page whose ONLY third-party code is the widget:

| Directive | Minimum | Why |
| --- | --- | --- |
| `default-src` | `'none'` (recommended start) | Then allow only what the table grants. |
| `script-src` | The origin(s) serving the widget file, e.g. `https://juliangt.github.io` (or `'self'` if you self-host) | The widget loads as one `<script src>` — IIFE `widget.iife.js` or ESM `widget.js` — and injects no scripts of its own. No `'unsafe-inline'`, no `unsafe-eval` (pinned: zero `eval()`/`new Function` in the shipped widget source — `tests/widgetSecurityAudit.test.ts`). |
| `style-src` | `'unsafe-inline'` | **The honest, non-negotiable one:** the widget injects its stylesheet as a `<style>` element inside the Shadow Root (`src/widget/index.ts` builds it; `src/widget/styles.ts` holds the CSS). CSP classifies `<style>` element content as inline style, so without `style-src 'unsafe-inline'` (or a per-release hash of the stylesheet) the widget renders unstyled. The widget sets no inline `style=` attributes, so the requirement is exactly this. The blast radius is CSS injection, not script execution — the script boundary is `script-src`, which stays strict. |
| `connect-src` | The relay origins you configured, e.g. `wss://relay.example.org` — or `wss:` to allow any secure WebSocket | Signaling rides `wss://` Nostr relays. With the `relays` attribute unset, the widget uses the transport's default relay pool (docs/security.md, "Public relay notice"), so an explicit origin list cannot be written — pin the relay list AND the CSP together. Note the engine rejects non-`wss://` relay entries (`validateRelayEntry`), so the widget can never be pointed at `ws:` or `http:` signaling. |
| `base-uri` | `'none'` | Hardening; the widget never navigates the page. |
| `frame-ancestors` | `'self'` + the embedding origins (HTTP header only; `<meta>` cannot deliver it) | For the child document in iframe mode (§2). The SPA's own frame-bust policy lives in docs/deployment.md. |

**WebRTC is not governed by CSP.** There is no `webrtc:` scheme: the peer connections (data channels, and media for call-capable hosts) and their ICE/STUN/TURN traffic are invisible to `connect-src`. Network-level controls (VPN, egress filtering) are the tool if your deployment must forbid direct peer connections; see §6 for what those connections expose.

No `img-src`, `media-src` or `font-src` is needed for the default widget: it renders text and emoji only. The opt-in `files` feature produces `blob:` **download** links for completed transfers — downloads are not fetch-directive-governed, but verify the flow under your own policy (and see the §2 `allow-downloads` note).

A complete example policy for a self-hosted chat origin with one pinned relay:

```
Content-Security-Policy:
  default-src 'none';
  script-src https://chat.example;
  style-src 'unsafe-inline';
  connect-src wss://relay.example.org;
  base-uri 'none';
  frame-ancestors 'none'
```

For comparison, the SPA's own meta CSP (`index.html`) is `default-src 'self'; script-src 'self' 'sha256-…' (the frame-bust bootstrap); style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' wss:; media-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests` — the widget needs a subset of the same shape.

## 4. Subresource Integrity (SRI)

The widget build emits a SHA-384 manifest next to the bundles: `packages/widget/dist/widget.sri`, one `<integrity>  <filename>` line per `<script>`-embeddable artifact — the IIFE (the SRI plugin runs once per build format, so the IIFE build's emission is the surviving manifest; the ESM bundle is consumed through bundlers and pinned by lockfiles, not by this manifest) — generated over the FINAL bytes by the build plugin (`gritosSriManifest` in `packages/widget/vite.config.ts`) and re-verified file-by-file by `scripts/check-sdk-bundles.mjs` at the tail of `npm run build:sdk` — a hash mismatch fails the build, so the manifest can never describe stale bytes. The release pipeline's `sdk-pages` store (issue #468) ships the pinned embed copy of exactly this pair: `widget.iife.js` + `widget.sri`, per version.

The embed:

```html
<script src="https://juliangt.github.io/gritos/sdk/1.4.0/widget.iife.js"
        integrity="sha384-<value from widget.sri>"
        crossorigin="anonymous"></script>
```

- **Pin the version in the URL.** SRI binds content, not identity: it proves the bytes are the ones you hashed, and a NEW release changes the hash — a URL pinned to `latest` turns every deploy into your breakage. Copy the hash for exactly the version you serve.
- `crossorigin="anonymous"` is required for SRI to apply to a cross-origin script (the CORS check), and it is the only attribute pair that works without credentials.
- To verify a copy by hand: `openssl dgst -sha384 -binary widget.iife.js | openssl base64 -A` and compare with the `widget.sri` line (the same computation `check-sdk-bundles.mjs` automates).
- Serve the manifest (`./integrity` export in the package map) next to the bundles if your deployment pipeline re-hashes artifacts.

## 5. Safe rendering and input hardening (audit results)

What a hostile peer (or a hostile page) can send the widget, and what actually happens — each row enforced by a standing test:

| Input | Enforcement | Enforcing test |
| --- | --- | --- |
| Raw HTML in a message (`<script>`, `<img onerror>`, `<iframe>`) | The parser emits no HTML — the widget builds DOM nodes only (`createElement`/`createTextNode`), so raw HTML is impossible by construction and renders as escaped text | `tests/widgetMarkdownSafety.test.ts` (wire→DOM), `tests/widgetSecurityAudit.test.ts` (renderer) |
| Links: `javascript:`, `data:`, `vbscript:`, `file:`, `blob:`, case/tab/newline/NUL scheme games | The shared `isSafeLinkUrl` gate (absolute `http:`/`https:` only) rejects the token — the construct renders as literal text; anchors carry `rel="noopener noreferrer"` | `tests/widgetSecurityAudit.test.ts` (17 scheme shapes), `tests/widgetMarkdownSafety.test.ts` (wire path) |
| Remote nicknames (envelopes, presence) | `sanitizeRemoteNick`: control/invisible characters stripped, length capped at 24 | `tests/widgetSecurityAudit.test.ts`; boundary origin: `src/lib/nickname.ts` |
| `room-from="hash" \| "path"` with a hostile URL | The helper resolves a PLAIN decoded string (never markup); at join time the engine's RF-02 gate (`[a-z0-9_-]{1,32}` after normalization) rejects it with the structured `room_name_invalid` error BEFORE any network call | `tests/widgetSecurityAudit.test.ts` (helper fuzz + real-element render/join) |
| Attribute typos (`mode="modal"`, bad `room-from`, malformed `relays` JSON) | Parsed, rejected, reported — never silently swapped for a guess (`src/widget/attributes.ts` philosophy) | `tests/widgetAttributes.test.ts` |
| Bridge frames (host↔iframe) | Exact-origin allow-list + `event.source` pin + strict schema, both ends (§2) | `tests/sdkBridgeProtocol.test.ts`, `tests/sdkBridgeSecurity.test.ts` |

The static half — zero `dangerouslySetInnerHTML`, zero `innerHTML`/`outerHTML` assignments, zero `insertAdjacentHTML`, zero `document.write`, zero `eval()`, zero `new Function()` across `src/widget/**` and `src/sdkBridge/**` — is asserted by the sweep in `tests/widgetSecurityAudit.test.ts`, which reads every file in those directories raw and fails on any USAGE match (new files are swept automatically).

## 6. What peers and the network see: WebRTC IP exposure

Room chat rides WebRTC. Once discovery succeeds, messages flow over direct browser-to-browser data channels (DTLS-encrypted at the transport). Direct P2P means **your IP address is visible to every peer in the room**, and the connection setup exposes it to the STUN/TURN infrastructure used to establish the channel — the transport's STUN defaults; Gritos adds no TURN relay of its own (the engine accepts a host-supplied `iceServers` list via `configureGritosCore`, but the `<gritos-chat>` attribute surface does not expose one). This is inherent to serverless P2P; it is disclosed in the app's onboarding and the Privacy tab, and it holds for the widget identically. If your threat model includes room members learning each other's IPs, mitigate at the network layer (VPN, Tor, or a TURN-relayed deployment you configure) — CSP cannot help here (§3).

**Tor Browser caveat, stated honestly.** WebRTC under Tor Browser behaves differently than in a standard browser: depending on version and configuration it may be disabled outright, fail to gather candidates through the SOCKS proxy, or connect in ways that do not share the proxy's anonymity properties — test YOUR exact target configuration before promising anything to Tor users, and expect the widget's peer discovery to degrade or fail there. What does follow Tor's proxy settings are the `wss://` relay connections: relay-side metadata (§7) still flows, attributed to the exit node's IP. An embed that must work for Tor users should say "relay metadata still visible" and nothing stronger.

## 7. What the Nostr relays see

Discovery and signaling ride public Nostr relays operated by third parties (the full notice, including the default relay pool and the run your browser opens, is docs/security.md — "Public relay notice"). For a widget embed, the relay observes:

- **Connection metadata:** your IP address (or your proxy's exit), the timing and duration of connections.
- **The room discovery topic** — an opaque hash, mode-dependent (§8): public and sealed rooms derive it as a plain SHA-256 of the room name; password (private) rooms derive it through a second PBKDF2-SHA-256 pass (600k iterations), so a relay observer cannot test password guesses against the topic without paying the work factor per guess. Never the room name itself.
- **SDP signaling:** the WebRTC offers/answers and ICE candidates exchanged through the relay to establish each peer connection — enough for the relay operator to correlate who joins which swarm when, not enough to read anything said afterwards.
- **Never message content.** Messages ride the WebRTC data channels, not the relay — in every mode, public included. What the mode changes is who can READ a payload once peers see it (§8), and whether the discovery topic is guess-testable (private rooms only are hardened).

In `private`/`sealed` rooms message payloads additionally travel as AES-256-GCM ciphertext between peers, and a relay observer holding recorded signaling still holds no key material. The widget's feature set has no DM surface; the DM disclosures in docs/security.md apply when a host builds DMs on `@gritos/core` itself, not to `<gritos-chat>` embeds.

## 8. Public vs. Private vs. Sealed — pick the right mode

The comparison table for product and legal teams. Runtime behavior is enforced by the cited suites; the app-level documentation of the same semantics is spec §9.4 and docs/security.md.

| | `public` | `private` (password) | `sealed` (passphrase) |
| --- | --- | --- | --- |
| Who can join | Anyone with the room NAME | Anyone with name AND password | Anyone with the share link |
| Relay-visible discovery topic | Plain SHA-256 of the name (guessable by design — the name IS public) | PBKDF2-SHA-256, 600k iterations (guess-testing costs the work factor per try) | Plain SHA-256 (discovery is public-by-link, deliberately) |
| Message payload between peers | NOT payload-encrypted — every room member reads everything; transport DTLS only | AES-256-GCM under the PBKDF2-derived room key | AES-256-GCM under the PBKDF2-derived passphrase key |
| Who can read messages | Everyone in the swarm | Holders of the password | Holders of the passphrase/link |
| Presence (who is in the room) | Visible to everyone in the swarm | Visible to members | Visible to anyone who joins the swarm (public-by-link) |
| Brute-force surface | The room name itself | Captured discovery topic + offline PBKDF2 (expensive per guess) | Captured ciphertext only — offline PBKDF2 per guess; discovery layer has no work factor |
| Relay sees message content | No (data channels) | No | No |
| Enforcing tests | `tests/roomManager.test.ts` | `tests/roomManagerPassword.test.ts` | `tests/roomManagerSealed.test.ts`, `tests/roomManagerModeIsolation.test.ts` |

Mode isolation is enforced at the derivation: a peer joining the same NAME under a different mode lands in a different swarm and the cross-mode marker contract drops/ignores mismatches (docs/security.md, "Room-mode convergence"). For regulated deployments: default to `sealed` (content confidentiality without key management) or `private` (adds discovery hardening), and say plainly in your UI that presence is visible to everyone who can reach the swarm in every mode.

## 9. Zero-trace: what the widget writes, and what that means

The widget's persistence DEFAULT is the engine's `'none'` mode: a full mounted lifecycle — connect, join, receive, send, destroy — performs **zero** `localStorage`, `sessionStorage` or IndexedDB writes (spied and asserted: `tests/widgetPersistence.test.ts`, engine-level guarantee: `tests/ephemeralPersistence.test.ts`). The session identity keypair is a fresh ephemeral ECDH P-256 keypair in JS memory, never persisted; the transport identity is ephemeral in every mode (`identity: 'none'` on every join, per docs/zero-trace.md); `panic()` and `destroy()` drop connections, caches and keys and leave nothing on disk to delete. `persistence="localStorage"` opts back into the SPA's documented §8.2 records — an explicit, deliberate choice for embeds that want reload survival.

What zero-trace does NOT claim is documented with equal precision in docs/zero-trace.md — the honest boundary, unchanged for embeds:

- **RAM is not a wipe surface.** In-memory keys, feeds and peer metadata live in the JS heap; JavaScript cannot zero them deterministically; GC, swap and crash dumps are outside the promise.
- **The host's own state is the host's.** If YOUR page stores message events (the bridge's `message` frames included), your storage is your own trace — the engine cannot see or wipe it.
- **A compromised context defeats everything** (malicious extensions, malware, process-memory readers).
- **Peers and relays see metadata by design** (§6, §7).

"Zero-backend" is the true claim: no Gritos server participates in any part of a conversation — discovery, signaling and delivery ride third-party relays and direct peer connections only. "Zero-knowledge", in the cryptographic sense, is NOT a blanket claim: true of password/sealed rooms and the engine's DM paths against the relay, false for public rooms (every peer reads every message) — use §8's table to say precisely which.

## 10. COPPA / GDPR: technical posture, not legal advice

The facts a deployer can put in front of counsel — the classification and the duties are yours:

- **No accounts, no server-side processing:** there is no Gritos service processing personal data; conversation data transits third-party Nostr relays (operator-controlled, see §7) and direct peer connections. If you run your own relays, you control that leg (the `relays` attribute; docs/security.md explains the pool-vs-socket distinction).
- **Data minimization by default:** no stored records on the visitor's device (§9); identity is a fresh ephemeral keypair per session; nicknames are auto-generated unless you preset one.
- **IP addresses are personal data** under GDPR, and they are exchanged peer-to-peer by design (§6) — a DPIA for a Gritos embed should cover peer-visible IPs and relay-visible connection metadata explicitly.
- **Children's deployments (COPPA and friends):** the technical posture offers no age gate, no parental-consent flow and presence visibility inside any reachable swarm; verifiable parental consent, moderation and disclosure duties sit with the operator of the service the widget is embedded in. Prefer `sealed`/`private` rooms on pinned relays, brief TTLs, and the `panic` feature, and review the §8 presence column with counsel before launch.
- **Ephemerality is not secrecy:** zero storage on the device does not stop a peer's browser from displaying, screenshotting or recording content — state that in your privacy notice rather than implying it.

## 11. The security audit checklist

The standing, CI-enforced version of the acceptance criteria — each invariant with its enforcing test. If a row's test fails, the invariant regressed; fix the code, not the test.

| Invariant | Where | Enforcing test |
| --- | --- | --- |
| Zero `dangerouslySetInnerHTML`, zero `innerHTML`/`outerHTML` assignment, zero `insertAdjacentHTML`, zero `document.write` in shipped embed source | `src/widget/**`, `src/sdkBridge/**` | `tests/widgetSecurityAudit.test.ts` (static sweep) |
| Zero `eval()`, zero `new Function()` in shipped embed source | same | same sweep |
| Markdown links restricted to absolute http/https; everything else inert literal text | `src/lib/markdown/parse.ts` gate + `src/widget/markdownDom.ts` re-check | `tests/widgetSecurityAudit.test.ts`, `tests/widgetMarkdownSafety.test.ts` |
| Raw HTML can never become markup in the widget | DOM-only rendering (`markdownDom.ts`) | `tests/widgetMarkdownSafety.test.ts` (wire→DOM attack suite) |
| Remote nicknames sanitized (control/invisible chars, cap) | `src/lib/nickname.ts` | `tests/widgetSecurityAudit.test.ts` |
| `room-from` cannot inject unsafe room names or values | `attributes.ts` + engine RF-02 gate | `tests/widgetSecurityAudit.test.ts`, `tests/widgetAttributes.test.ts` |
| Bridge: exact-origin allow-list, wildcard-impossible, source pin, strict schemas both ends, never `"*"` on the wire | `src/sdkBridge/**` | `tests/sdkBridgeProtocol.test.ts`, `tests/sdkBridgeSecurity.test.ts` |
| Persistence default writes nothing (storage + IndexedDB) | engine `'none'` mode | `tests/widgetPersistence.test.ts`, `tests/ephemeralPersistence.test.ts` |
| Mode boundaries (payload encryption, discovery topic hardening) | `src/lib/p2p/roomManager.ts` | `tests/roomManagerPassword.test.ts`, `tests/roomManagerSealed.test.ts`, `tests/roomManagerModeIsolation.test.ts` |
| SRI manifest hashes match the shipped bundles | `packages/widget/dist/widget.sri` | `scripts/check-sdk-bundles.mjs` (in `npm run build:sdk`) |

## 12. Reporting

Vulnerabilities go through the private channel in [SECURITY.md](../SECURITY.md) — never through public issues. The app-level threat model and accepted trade-offs: [security.md](security.md) and [spec §9.5](spec.md); the ephemeral-mode analysis: [zero-trace.md](zero-trace.md).
