# Security Policy

Gritos is a serverless P2P chat that runs entirely in the browser: there is no server, no backend and no account database to compromise. Vulnerability reports are welcome and are handled privately — thank you for helping keep users safe.

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 1.x     | :white_check_mark: |

v1.x is the only supported line, and only the **latest release built from `main`** receives security fixes. There is no LTS or backport policy: if you run an older v1.x release, upgrade rather than patch.

## Reporting a Vulnerability

Use **GitHub's private vulnerability reporting** — open this repository's **Security** tab and click **"Report a vulnerability"**. This is the only supported disclosure channel.

- **Never open a public GitHub issue for a security report**, even for something that looks trivial.
- Please include:
  - the affected version (git tag or commit hash) and the browser(s) you tested;
  - a minimal reproduction — steps, crafted payloads, protocol envelopes or a patch;
  - your impact assessment, mapped against the scope below.

## Response Expectations

- You will get an **acknowledgement within 7 days** of filing.
- The reporter is kept informed through triage, fix and release.
- Credit in the fix's release notes unless you ask to remain anonymous.

## Scope

**In scope**

- **P2P protocol** — application `Envelope` handling in `src/lib/p2p/`: resistance to malformed, replayed or flooded messages from malicious peers.
- **Cryptography** — identity keys and the IndexedDB vault, E2EE direct messages (ECDH + HKDF + AES-256-GCM), room-key derivation (PBKDF2-SHA-256), password-room `roomId` derivation (PBKDF2-backed since issue #151), TOFU fingerprints.
- **CSP / XSS in the shipped bundle** — the strict CSP meta, the safe Markdown renderer, the frame-bust bootstrap script.
- **Dependency-level issues in the runtime bundle** — dependencies are exact-pinned and `npm audit --audit-level=high` gates CI; report anything that gate would miss.

**Out of scope — accepted limitations**

The following are documented trade-offs, not vulnerabilities (threat model: [docs/spec.md §9.5](docs/spec.md)). Reports arguing otherwise are still welcome, but may be closed as wontfix:

- Same-origin compromise (malicious extension with host permissions, malware on the device): a fully compromised origin can reach `localStorage` and IndexedDB and abuse the identity key despite the at-rest wrapping.
- WebRTC metadata exposure: connected peers and relay operators see your IP address; discovery leaks join timing and opaque room ids.
- Weak room passwords: every password guess against a password room costs a full PBKDF2-SHA-256 pass (600,000 iterations) on BOTH paths — the room key, and since issue #151 the relay-visible discovery id too, so a relay observer can no longer test candidates with two fast SHA-256s (roughly 4,600× the old discovery cost per guess). Brute force remains possible in principle — at 600,000 iterations per candidate — so a trivial password is still eventually recoverable: long, random passphrases stay the user's responsibility. Sealed rooms (issue #294) scope this limitation to CONTENT only: their discovery id is a fast public hash by design (the link must find the swarm, so discovery has no work factor in this mode), while the content key still costs the full PBKDF2 pass per guess — an offline brute force against a sealed room is possible only from captured ciphertext, never from the discovery layer, and joining the swarm exposes only metadata (presence, nicknames, your IP), never a readable message.
- _Harvest now, decrypt later_ on DMs against a **quantum** adversary: the session-ephemeral derivation (issue #93, completed by the identity-bound v3 of issue #138) fixed the classical half — a post-session compromise of the long-lived identity private keys no longer decrypts recorded history, and a copied public identity key cannot impersonate — but all the *public* keys of the agreement are announced unencrypted inside the data channel, so an adversary with a cryptographically relevant quantum computer recomputes every ECDH term from recorded traffic alone and decrypts **every** recorded DM session (spec §9.6). The mitigation — a hybrid post-quantum key agreement — is tracked in issue #137.
- Relay availability or malice: relays are third-party infrastructure and are documented as untrusted (see the ["Public relay notice"](docs/security.md#public-relay-notice)).
- Physical or device compromise where the app already documents the residual risk.

For the complete picture, read the threat model in [docs/spec.md §9.5](docs/spec.md) plus the [security model](docs/security.md) and the [limitations reference](docs/limitations.md).
