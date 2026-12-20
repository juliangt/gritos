# Recipe 6 — Web3 / DeFi P2P trade chat (OTC desk)

An over-the-counter negotiation room for Web3 desks: traders meet in a **private (password) room on relays the desk controls**, negotiate in the open room, and move to **sealed E2EE direct messages** with a **TOFU fingerprint verification flow** before anything sensitive is discussed. The persona: a Web3/DeFi platform that cannot route counterparty negotiations through a custodial chat service.

Built on the headless `@gritos/core` client plus the `@gritos/core/dm` capability.

## Run it

Works today from this repo (the module imports the local build):

```bash
npm run build:sdk               # once — produces packages/core/dist/*.js
python3 -m http.server 8080     # from the repo root
# open http://localhost:8080/examples/sdk/p2p-trade-chat/
```

ES modules need `http://` (any static server). Open two tabs to simulate two traders: both join the lounge, open a DM from the counterparty list, exchange sealed messages, then paste the counterparty's published fingerprint into the verify box and watch the ✓ mark land.

After npm publish the imports swap for the package specifiers — the code is unchanged otherwise:

```js
import { createGritosClient } from '@gritos/core'
import { withDirectMessages } from '@gritos/core/dm'
```

(the module is compile-checked against the built declarations by `tests/sdkConsumerTypes.test.ts`).

## The three security layers, and where each one's honesty ends

### 1. Custom relays

`createGritosClient({ relays: ['wss://relay.otc-desk.example', ...] })` replaces the default relay pool — the signaling/metadata leg becomes YOUR infrastructure (`wss://` only, max 5 entries, `invalid_relay` on a bad entry). Relay observers see connection metadata and SDP signaling, **never message content** (`docs/sdk-security.md §7`).

### 2. The private room

`joinRoom('otc-lounge', { mode: 'private', password })` keys BOTH discovery and payloads from name+password: a peer without the password cannot even find the swarm, and room payloads travel AES-256-GCM sealed (mode comparison: `docs/sdk-security.md §8`).

### 3. The sealed DM + TOFU

DM payloads ALWAYS travel sealed with the untouched v4 DM key — there is no cleartext fallback (`docs/sdk.md §4.5`). Trust-on-first-use pins the first-seen fingerprint per channel; the flow the recipe wires:

| Step | Call |
| --- | --- |
| Open the room-backed channel | `dm.open(peerId)` — syncs the TOFU pin from the KEYS-derived fingerprint (never the spoofable self-declared one) |
| Read the pin state | `dm.pinStatus(peerId)` → `{ pinned, fingerprint, verified }`; `dm.peerFingerprint(peerId)` → the live keys-derived fingerprint |
| Verify out of band | `dm.verifyContact(peerId, publishedFingerprint)` → `'verified' \| 'mismatch' \| 'unknown-peer' \| 'invalid-payload'`. The accepted payload spellings are the same gate the app's contact QR uses: a bare fingerprint (8×4 spaced or compact, either case) or the `#contact=<fp>` link form. A match stores the ✓ mark on the session's pin |
| Mark manually | `dm.setVerified(peerId, true)` when the confirmation happened outside the flow |
| Watch for key changes | `dm:key_changed` on `client.on(...)` — the pinned fingerprint stopped matching the live one. **This warning cannot be silenced** (any verification mark is outranked by a live mismatch); treat the flip as stop-the-world: re-verify out of band before trusting anything new |

In the zero-trace `'none'` persistence default, TOFU pins are per-session (memory-only — `docs/zero-trace.md`); a deployment that wants pins to survive reloads opts into `persistence: 'localStorage'` and gets the documented `gritos:tofu` records.

## What this recipe does NOT give you

- **No escrow, no transaction handling** — this is a communication channel; the trade itself is yours.
- **IP visibility**: peers see each other's IP addresses by design (`docs/sdk-security.md §6`).
- **TOFU is not identity**: the pin proves key continuity from first contact, nothing more. Out-of-band verification (step 3) is what upgrades it — and a key change always re-opens the question.
- Not legal advice; the platform's own compliance duties are its own (`docs/sdk-security.md §10`).
