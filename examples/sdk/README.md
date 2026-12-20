# Gritos SDK examples

Six runnable recipes for the six target personas of the embeddable SDK — the full table with links lives in **[docs/sdk.md §7](../../docs/sdk.md)**.

| Recipe | Persona | Surface |
| --- | --- | --- |
| [`class-discussion/`](class-discussion/) | Static site / Education | `<gritos-chat>` inline embed |
| [`doc-annotations/`](doc-annotations/) | DevTools / Collaboration | headless core + `@gritos/core/board` |
| [`anonymous-dropbox/`](anonymous-dropbox/) | Journalism / Whistleblowing | `<gritos-chat>` sealed + panic |
| [`support-line/`](support-line/) | Mental Health / Support line | `<gritos-chat>` launcher + panic |
| [`game-lobby/`](game-lobby/) | Indie Multiplayer Web Game | headless core + `@gritos/core/data` |
| [`p2p-trade-chat/`](p2p-trade-chat/) | Web3 / DeFi | headless core + `@gritos/core/dm` |

## Running them

```bash
npm run build:sdk                    # once: builds packages/*/dist (the recipes import the LOCAL build)
python3 -m http.server 8080          # from the repo root
# widget recipes:  http://localhost:8080/examples/sdk/<recipe>/
# headless recipes: the same URLs (they import ESM from the built dist and
#                   need http:// — file:// works only for the widget ones)
```

## The shared appId preload (`config.js`)

Every recipe loads [`config.js`](config.js) before its own code. It is **one place to point all examples at YOUR appId** — the swarm namespace that keeps your rooms yours (different appIds can never discover each other):

```js
globalThis['GRITOS_SDK_APP_ID'] = 'bebf21e4-20ea-4626-9e88-f450626b6b8e/gritos-dev'
```

The default is this repository's **dev fixture** (the `VITE_TRYSTERO_APP_ID` in `.env.example`) — the same value the SPA uses under `npm run dev`. That means an example tab and a dev-app tab share a swarm namespace for testing: open `#lobby` in the dev app and the same room name in an example (they are separate rooms only because the names differ — use the same name to meet in one swarm).

If your `.env` carries a different `VITE_TRYSTERO_APP_ID`, change the one line in `config.js` to that value. For a real deployment, use your OWN appId instead — never ship an embed pointing at someone else's namespace.

## Widget recipes vs headless recipes

- The **widget recipes** (class-discussion, anonymous-dropbox, support-line) load `packages/widget/dist/widget.iife.js` and need no build tools of their own; the inline script under each `<gritos-chat>` applies the `config.js` preload before the element upgrades.
- The **headless recipes** (doc-annotations, game-lobby, p2p-trade-chat) are ES modules importing `packages/core/dist/` — serve over `http://` (any static server from the repo root).
- The 1.4.0 release swaps the widget recipes' local `<script src>` for the version-pinned GitHub Pages copy with SRI — `https://juliangt.github.io/gritos/sdk/1.4.0/widget.iife.js` (the contract: [docs/sdk-security.md §4](../../docs/sdk-security.md)).
