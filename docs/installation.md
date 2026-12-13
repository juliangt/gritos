# Installation & local development

Everything needed to run gritos from source: requirements, setup, the npm scripts and the one build-time variable. Deploying the built bundle to a public host is [deployment.md](deployment.md); cutting a release is [release.md](release.md).

## Requirements

- **Node.js ≥ 26** — `.nvmrc` pins the exact version, so `nvm use` in the repository root is enough.
- **npm ≥ 11** — the version that ships with Node 26.
- **A browser with Web Crypto and WebRTC** (desktop notifications are optional): any evergreen browser. Both APIs require a **secure context**, so the app works over **HTTPS or `localhost`** — plain HTTP on a LAN address will not connect.

## Local development

```bash
git clone https://github.com/juliangt/gritos.git
cd gritos
npm install
cp .env.example .env   # required: VITE_TRYSTERO_APP_ID — see Configuration
npm run dev            # Vite dev server, http://localhost:5173
```

Open two browser tabs, pick a nickname, and you are two peers. Each tab is a distinct peer (the transport identity is per page load), so a single browser is enough to try the whole product — you will see your own nickname twice with a disambiguation suffix, which is the documented multi-tab behavior.

## Scripts

| Script            | What it does                                               |
| ----------------- | ---------------------------------------------------------- |
| `npm run dev`     | Vite dev server with hot reload (CSP meta stripped in dev) |
| `npm run build`   | `tsc -b` (strict type-check) + `vite build` → `dist/`      |
| `npm run preview` | Serves the production build from `dist/`                   |
| `npm test`        | Runs the Vitest suite (`vitest run`) — see [testing.md](testing.md) |
| `npm run lint`    | ESLint (flat config, typescript-eslint + react plugins)    |
| `npm run format`  | Prettier over the repository                               |

## Configuration

| Variable               | Default in `.env.example`                         | What it does                                                              |
| ---------------------- | ------------------------------------------------- | ------------------------------------------------------------------------- |
| `VITE_TRYSTERO_APP_ID` | `bebf21e4-20ea-4626-9e88-f450626b6b8e/gritos-dev` | Trystero **appId** — the peer-discovery namespace (issue #90, spec §9.4). |

The appId is the namespace Trystero uses to introduce peers: **only builds sharing the same appId can discover each other** — different appIds are fully isolated swarms. Set it in `.env` (git-ignored; `.env.example` is the committed template) or in your host's build environment. It is **build-time only**: Vite inlines it during `vite build`, and a build without it refuses to join rooms with a clear runtime error rather than silently forking the swarm.

The asymmetry matters when debugging "why can't I see my other tab?": a **missing** value fails loudly at join time, but a **wrong-but-present** value is silent — every tab sits at "Looking for people…" forever. Every `vite build` therefore logs the value it is about to bake:

```
appId baked into this bundle: <value> — builds with a different value cannot discover these peers
```

Read that line to know what a bundle carries. Vitest builds bake a fixture value (`gritos-app-v1`) by design, and the build guard fails a real build that would ship it (issue #325).

## Production build

```bash
npm run build    # type-check + static bundle → dist/
npm run preview  # serve dist/ locally to sanity-check it
```

`dist/` is a plain static site with a relative base: it works at a domain root or any subpath without reconfiguration. Hosting recipes, recommended security headers and the iOS caveat live in [deployment.md](deployment.md).

## Troubleshooting

- **Tabs never find each other** — the appId is build-time: if you changed `.env`, rebuild (or restart the dev server) on both sides, and make sure both builds carry the same value (the build log line above).
- **Nothing connects over plain HTTP** — Web Crypto/WebRTC need a secure context; use `localhost` or serve over HTTPS.
- **`npm install` fails on the engine check** — Node 26 is required (`nvm use`; `.nvmrc` pins it).
- **Relays unreachable** — the bundled default pool is public infrastructure and can be down; pick your own relays on the home screen or in Settings → Network (see the [relay runbook](runbook-trackers.md)).
