# Recipe 2 — Document annotations (DevTools / Collaboration)

A document-review room bound to the document's URL fragment, with comments in one panel and an optional shared sketch board in the other. The persona: a tooling or collaboration team that wants review presence on a spec/PR/design page with **no backend, no accounts, no persistence** — teammates open the same link and land in the same swarm.

Built entirely on the **headless `@gritos/core`** client (chat via the typed event stream, board via the `@gritos/core/board` capability). This recipe also demonstrates the one-client-per-page rule: the board capability attaches to the SAME client that runs the chat.

## Run it

Works today from this repo (the module imports the local build):

```bash
npm run build:sdk               # once — produces packages/core/dist/*.js
python3 -m http.server 8080     # from the repo root
# open http://localhost:8080/examples/sdk/doc-annotations/#spec-draft-v2
```

ES modules need `http://` — any static server works; opening from `file://` will not (the browser blocks module imports there). Two tabs open on the same hash join the same room: type in one, see it in the other; sketch on the board and watch both canvases converge.

After npm publish the imports swap for the package specifiers — the code is unchanged otherwise:

```js
import { createGritosClient } from '@gritos/core'
import { withBoard } from '@gritos/core/board'
```

(the recipe module is compile-checked against the built declarations by `tests/sdkConsumerTypes.test.ts`, so the snippet cannot drift from the API).

## How the room binds to the document

`location.hash` is the room selector: `#spec-draft-v2` becomes room `spec-draft-v2`. The engine's room gate is `[a-z0-9_-]{1,32}` after normalization (`room_name_invalid` otherwise), so `roomNameFromHash` slugs any pasted fragment into a valid name and falls back to `doc-review` when the hash is empty. Note `public` mode here is plaintext by design (everyone in the swarm reads everything — `docs/sdk-security.md §8`); a confidential review should join with `{ mode: 'private', password }` or `{ mode: 'sealed', passphrase }` instead (§4.2 of `docs/sdk.md`).

## What the board capability demonstrates

| Call | Contract |
| --- | --- |
| `withBoard(client)` → `board.room(roomId)` | One handle per conversation; `null` before that room is joined — the recipe resolves it after `joinRoom` settles |
| `handle.requestSync()` | The catch-up ask — call it when the board OPENS (1/min politeness budget) |
| `handle.onChange(repaint)` | Fires on every effective op (remote or local) with the new immutable state |
| `handle.createStroke({ tool, color, size, pts, done })` | Builds a wire-valid stroke (fills id + per-author seq; runs the wire's validation gate — `null` for an invalid shape). Points are int pairs in the engine's fixed 10000×7000 space |
| `handle.draw(stroke)` | Applies locally AND broadcasts; the local fold is the render source |
| `handle.undo(ids)` / `handle.clearOwn()` | Author-scoped (R4): they touch only YOUR strokes, on every peer |
| `handle.snapshot()` / `selfAuthorId()` | The immutable state read and the author id the engine stamps your ops under |

Teardown: `client.destroy()` on `pagehide` — idempotent, and in the zero-trace `'none'` persistence default there is nothing on disk to wipe afterwards.
