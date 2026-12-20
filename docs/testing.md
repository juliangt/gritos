# Testing

How the test suite works: how to run it, what it covers and the conventions it follows. The manual QA checklist lives in [qa-checklist.md](qa-checklist.md); the release pipeline runs this suite twice per release — see [release.md](release.md).

## Running the tests

```bash
npm test                            # the full suite, once (vitest run)
npx vitest                          # watch mode during development
npx vitest run tests/protocol.test.ts   # a single suite
```

The suite is pure unit/integration testing — it runs offline, needs no relays and never opens a real connection. For end-to-end validation the project convention (AGENTS.md) is: full lint + test + build, plus a manual smoke check of the affected behavior in two browser tabs, with the rows of [qa-checklist.md](qa-checklist.md) as the script.

## What the suite covers

The suites live flat under `tests/` at the repository root (one file per concern) and span:

- **Cryptography** — roomId derivation (the three room modes' isolation matrix), the DM key agreement (v3 derivation, header authentication), room-key sealing, the at-rest key vault, fingerprints.
- **Protocol & transport seams** — envelope shape and drop-whole validation, dedup, TTL expiry, bounded resend, history gossip replay, room-mode mismatch handling, rate caps. Trystero itself is only ever imported through the `roomManager` seam and replaced with test doubles, so no suite touches the network.
- **UI components** — Testing Library suites under jsdom for the chat surfaces, onboarding, settings tabs, dialogs, the peer panel, the drawing board, calls and the stats HUD, including the a11y assertions (roles, names, focus).
- **Build output** — `buildOutput.test.ts` pins the emitted chunks (the lazy `jsqr` split must never ride the initial bundle), the service worker precache shape and the CSP.
- **SDK** (see [sdk.md](sdk.md) §8) — the packages' exports maps are resolved by a real esbuild consumer build (`sdkPackageResolution.test.ts`), the BUILT declarations are type-checked by realistic consumer files AND every `examples/sdk/` recipe module (`sdkConsumerTypes.test.ts`), the recipes' element vocabulary and the `docs/sdk.md` API tables are pinned against the source (`sdkRecipes.test.ts`, `sdkDocs.test.ts`), and the embed guarantees ride the Shadow-DOM IIFE smoke (`widgetIifeBundle.test.ts`) and the zero-storage lifecycle pins (`widgetPersistence.test.ts`). The compile-against-dist halves self-skip on a fresh checkout without `packages/…/dist`.
- **i18n** — key parity across `en`/`es`/`pt` is compile-enforced by `tsc -b`; the load-bearing Spanish and Portuguese disclosures are additionally pinned verbatim by dedicated suites.
- **Data hygiene** — `aboutCatalog.test.ts` re-compares every pinned version, license and copyright line in the About catalogue against `package.json`/`package-lock.json` and fails on any bump; `dependabotHygiene.test.ts` pins the workflow permission shapes; `appId.test.ts` guards the build-time appId handling.
- **Documentation guards** — the convention below.

## Conventions

- **Environment per file**: the default is a plain node environment; files that render components declare `// @vitest-environment jsdom` at the top (~half the suite). There is no global jsdom setup.
- **Deterministic and offline**: crypto runs on the runtime's Web Crypto (Node 26 ships the hybrid KEMs, which is what lets the post-quantum tests round-trip ML-KEM — see [post-quantum.md](post-quantum.md)); time-dependent behavior uses `vi.useFakeTimers()`; no suite reads the filesystem — markdown surfaces are imported with Vite's `?raw` transform so assertions run against the exact bytes on disk.
- **Mixed-build safety is pinned per feature**: additive wire fields are tested in both directions (an old build ignores the unknown field, a new build reads absence as no-gate), mirroring the protocol's versioning rules (spec §7/§12.3).

## The documentation-guard convention

A family of suites imports the markdown surfaces (`README.md`, `docs/features.md`, `docs/security.md`, `docs/spec.md`, …) with `?raw` and pin **exact phrases** — for example `setupQrDocs.test.ts` asserts the README's Setup QR bullet still carries the origin-locked caveat, and `postQuantumDocs.test.ts` keeps the four post-quantum surfaces (SECURITY.md, spec §9.6, security.md, limitations.md) from drifting apart. The intent: user-facing guarantees cannot quietly lose their documentation.

If your change moves or rewords documented behavior, **update the pins in the same PR** so the guards keep asserting the new, truthful text — never weaken or delete a guard to make a red suite green. `tests/*Docs.test.ts` files are the usual suspects; a failure names the file and the phrase.

## CI and release gates

- **CI is manual-only** (`.github/workflows/ci.yml` triggers on `workflow_dispatch` alone — an explicit team decision, see AGENTS.md at the repo root). One dispatch runs `npm audit --audit-level=high` → lint → test → build and uploads `dist/`.
- **Every PR** is validated with the closest end-to-end equivalent before review: full lint + test + build, plus the manual smoke check described above.
- **Releases** run the suite twice (pre-flight on `develop`, again on the release tag before the deploy) — the procedure is [release.md](release.md).
- Dependency supply chain: exact-pinned versions, a weekly scheduled audit workflow, and Dependabot update PRs — the details live in [security.md](security.md)'s supply-chain section.
