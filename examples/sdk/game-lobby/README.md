# Recipe 5 — Match lobby + data channel (Indie Multiplayer Web Game)

A match-ID room that combines **lobby chat** (the ordinary message feed) with the **ephemeral custom data channel** (`sendData` / `onData`) for game-state frames — ready flags, ticks, cursors, turn updates. The persona: an indie web game that wants player presence and state sync with **no matchmaking server and no WebRTC plumbing of its own**.

Built on the headless `@gritos/core` client plus the `@gritos/core/data` capability.

## Run it

Works today from this repo (the module imports the local build):

```bash
npm run build:sdk               # once — produces packages/core/dist/*.js
python3 -m http.server 8080     # from the repo root
# open http://localhost:8080/examples/sdk/game-lobby/#match-7f3a
```

ES modules need `http://` (any static server). Open two tabs with the SAME hash — they join the same match room: chat travels both ways, the ready flag flips on both sides, and "Whisper to first peer" sends a directed frame only the other tab receives.

After npm publish the imports swap for the package specifiers — the code is unchanged otherwise:

```js
import { createGritosClient } from '@gritos/core'
import { withData } from '@gritos/core/data'
```

(the module is compile-checked against the built declarations by `tests/sdkConsumerTypes.test.ts`).

## The match-ID pattern

The URL fragment is the match id: `#match-7f3a` becomes room `match-7f3a` (`matchRoomName` slugs it into the engine's RF-02 name gate). Give the room name to the players who share the match — the swarm exists exactly as long as its peers do. For a competitive game where spectators must not read payloads, join with `{ mode: 'private', password }` or `{ mode: 'sealed', passphrase }`: the app-data frames are then sealed with the SAME room key as chat (`docs/sdk.md §4.5`).

## What the data channel guarantees (read before designing frames)

| Contract | Detail |
| --- | --- |
| Best-effort, ephemeral | No local echo, no receipts, no history, no pending queue — a room still hunting for peers delivers nothing. Design for re-send at the application layer when you need reliability |
| Size | Payloads are JSON or `Uint8Array`, ≤ 48 KiB, rejected whole (never truncated) |
| Topics | 1..64 chars, `[A-Za-z0-9][A-Za-z0-9._:~-]*`, never a reserved protocol name; subscribe-time validation (a bad topic throws `invalid_config` — a programming error, not a drop) |
| Rate | Per-peer rolling cap, 120/min default (configurable at attach via `maxMessagesPerMinute`, clamp 1..600 — never disableable). `sendData` returns `false` and the structured reason rides `data.on('error')` — never an exception, so a game loop keeps ticking |
| Directed sends | `{ to: peerId }` targets ONE peer at the transport level — other peers never receive the bytes |
| Identity | Every frame carries the sender's `peerId` (DTLS-authenticated) and its crypto-trusted `fingerprint` (null until the peer announces keys) |
| Chat parity | The channel rides the room's existing WebRTC data channels; zero chat side effects |

The recipe's frames: topic `lobby.ready` carries `{ ready: boolean }`; topic `game.tick` carries directed `{ pulse: timestamp }` frames. Scale the same shapes up to position streams — and for high-frequency producers, subscribe through `data.onData(...)` directly with your own throttling rather than re-rendering per frame.

## Security notes for the deployment

- Room mode and its honest semantics (`public` is plaintext by design): `docs/sdk-security.md §8`.
- WebRTC exposes player IP addresses to the room; relays see connection metadata — never message content: `docs/sdk-security.md §6–§7`.
- Nothing is stored on the player's device (the `'none'` persistence default): `docs/zero-trace.md`.
