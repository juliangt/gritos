# Deployment (static hosting)

The build output is a plain static site: serve `dist/` over **HTTPS** from any file host. Web Crypto and WebRTC require a secure context, so plain HTTP (other than `localhost`) will not work.

The build uses a **relative base** (`base: './'` in `vite.config.ts`): all asset URLs in `dist/index.html` are relative, so the same build works at the root of a domain, on a GitHub Pages project site (`https://<user>.github.io/<repo>/`), under a Netlify subpath, or in any nginx `location` — no per-host reconfiguration needed.

## Service worker / offline shell (issue #104)

`npm run build` also emits `sw.js` with a content-hashed precache of that exact build (a tiny Vite plugin injects the file list and the `gritos-shell-v…` cache version at build time). Served from `./sw.js`, its scope covers subpath deployments; the shell — document, manifest, icons and hashed assets — is answered cache-first, while anything cross-origin (the `wss:` relay sockets first among them) passes through untouched and is never cached. On a new deploy the updated worker installs and **waits**; on the visitor's next visit a local toast ("New version available") offers "Reload", whose reload activates the new version and deletes the previous caches. There is no `skipWaiting` and no silent swap: an open session keeps running the version it loaded until the user reloads. `npm run dev` stays SW-free (the worker is production-only, mirroring the dev-only CSP strip). Service workers share the HTTPS requirement of the secure context — they simply do not register over plain HTTP. **iOS Safari caveat:** add-to-home-screen works, but iOS has no install prompt and other PWA gaps (occasional service-worker quirks), so treat iOS as best-effort/partial support.

## The Trystero appId is the peer-discovery namespace (issue #325)

The appId comes from `VITE_TRYSTERO_APP_ID` (`.env` or the build environment — see `.env.example`), is **baked into the bundle at build time**, and _is_ Trystero's peer-discovery namespace: two deployments built with different values connect to their relays fine and then never discover each other — every tab sits at "0 peers" forever, with no error anywhere. A **missing** value is loud (joins fail at runtime with a clear error, issue #90); a **wrong-but-present** value is silent — that is the exact fork risk this section exists to prevent.

Every `vite build` therefore logs the value it is about to bake — read that line to know what a bundle carries:

```
appId baked into this bundle: <value> — builds with a different value cannot discover these peers
```

Two build environments are guarded: one that exports the vitest fixture value `gritos-app-v1` **fails outright** (that literal is the test suite's contamination fingerprint — vitest exports its `test.env` into `process.env`, and Vite resolves `process.env` with the highest priority over `.env`); a build with no value at all logs a warning, and its joins fail at runtime.

To verify an already-built `dist/`, grep the bundle — the value ships as a string literal, so it survives minification:

```bash
grep -rlo '<your-app-id>' dist/assets/ | head -1   # present = baked into this build
grep -rl 'gritos-app-v1' dist/assets/              # must find nothing: the fixture value never ships
```

## The build stamp tells you what is deployed (issue #384)

Every build bakes its git identity — `git describe --tags --dirty --always` (the version) and `git rev-parse HEAD` (the full commit) — via the `__GRITOS_BUILD_INFO__` define at build time, compile-time only like the appId above. The running app shows the facts in two places: a mono `vX.Y.Z · sha7` line under the sidebar's identity footer (the full sha in the tooltip) and a "This build" section in Settings → About. Because the deploy workflow checks out the newest `vX.Y.Z` tag before building, the stamp on the deployed site **is** the deployed release; a locally built bundle from a dirty tree honestly says `v1.1.6-dirty`, and a build whose environment has no git facts (or no tags) renders nothing at all — never a guess.

## Hosts

**GitHub Pages**

For this repository, deployment is automated by the **Deploy to GitHub Pages** workflow (`.github/workflows/deploy-pages.yml`): it always ships an explicit `vX.Y.Z` tag (never a branch) — dispatched by hand it deploys the newest tag (or the `tag` input's tag, which is the rollback path), and the **Release** workflow (`release.yml`) invokes it with the exact tag it just cut as the final step of a release (issue #361). Either way it gates on the full test suite, builds with the `VITE_TRYSTERO_APP_ID` repository variable and publishes via `actions/upload-pages-artifact` + `actions/deploy-pages`. The deploy also serves `badges/tests.json` next to the app — a shields.io endpoint JSON with the deployed build's passed-test count, consumed by the README "Tests" badge. Releases are cut from `develop`; the runbook — including rollback, hotfixes and the agent-operated flow — is **[docs/release.md](release.md)**. One-time prerequisites: Settings → Pages → Source "GitHub Actions", and the `VITE_TRYSTERO_APP_ID` repository variable (Settings → Secrets and variables → Actions → Variables).

Building by hand (forks, self-hosters)? Any static host works: `npm run build`, then publish `dist/` — the relative base (`base: './'`) makes the same build work at a domain root or a project subpath.

**Netlify**

```bash
npm run build
# Build command: npm run build — Publish directory: dist
```

**nginx (or any web server)**

```bash
npm run build
# serve the dist/ directory over TLS, e.g.:
#   root /srv/gritos/dist;
#   index index.html;
```

## Notes

- **HTTPS is mandatory** for Web Crypto/WebRTC on non-localhost origins.
- **Frame-busting is built in (issue #27):** the inline bootstrap script in `index.html` detects when the page runs inside a frame and refuses to boot — it replaces the document with a warning ("For security, this app cannot run inside a frame or iframe. Open it in its own tab to continue.") instead of starting the app. This in-page fallback is what keeps header-less hosts such as GitHub Pages usable, because browsers ignore `frame-ancestors` in a `<meta>` CSP (the only CSP delivery GitHub Pages supports).
- **Recommended host headers** (self-hosters can do better than the in-page fallback — defense in depth):
  - `Content-Security-Policy: frame-ancestors 'none'` (or `X-Frame-Options: DENY`) — forbids embedding at the HTTP layer.
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
- Single-page app with no routes: no rewrite rules are needed beyond serving `index.html` at `/`.
