# Release (develop → main → GitHub Pages)

Every release is **one dispatch** of the **Release** workflow (`.github/workflows/release.yml`, issue #361). It cuts the version from `develop`, merges into `main`, tags, publishes the GitHub Release, records the SDK embed copies on the `sdk-pages` store and deploys to Pages automatically — with a pre-flight gate that fails before a single mutation, and the full test suite run twice (on `develop` before the cut, on the tag at the deploy). Humans and agents never bump versions, merge to `main` or push release tags by hand: `main` has exactly one writer, the pipeline.

## The two branches

- **`develop`** — the default branch and the integration branch. Every feature/fix/audit branch PRs into it. Nothing here is promised to users.
- **`main`** — the production mirror. Written only by the release pipeline (plus hotfixes, below). Every commit on `main` is a release; tags are always cut on `main`, which is exactly what the deploy ships.

## What one dispatch does

1. **Pre-flight (fail before any mutation)**: the requested version must be strict `X.Y.Z` semver (no leading `v`), strictly greater than `package.json`'s, and `vX.Y.Z` must not exist yet; then the full suite runs on `develop`, and the SDK build gate runs `npm run build:sdk` (issue #468 — the artifact suites skip on a fresh checkout, so this is the only place budgets, SRI and declarations are verified). Anything red aborts with the repository untouched — re-dispatching is always safe after a pre-flight abort.
2. **Bump** on `develop`: `npm version X.Y.Z --no-git-tag-version`, then the commit is created **through the Git data API** (blobs → tree → commit → ref update) and pushed as `chore(release): vX.Y.Z`. The version lives in exactly two files (`package.json`, plus `package-lock.json` in its two spots); `npm version` rewrites both. The API detour is deliberate: the default-branch ruleset requires **verified signatures**, and only API-created commits carry GitHub's signature — a plain `git commit` from the runner would be rejected.
3. **Release PR `develop → main`**: opened (or reused, if a previous one is still open) and merged by the pipeline. It is the only PR that ever targets `main`.
4. **Tag + release**: annotated `vX.Y.Z` on the merge commit, pushed; the GitHub Release is published with auto-generated notes.
5. **SDK version store (issue #468)**: `scripts/publish-sdk-pages.mjs` commits the built widget artifacts (`widget.iife.js`, `widget.js`, `widget.sri`) to the append-only **`sdk-pages`** branch under `sdk/<version>/`. Pages replaces its whole artifact on every deploy, so this store is what keeps every older version's pinned embed URL (`https://juliangt.github.io/gritos/sdk/<version>/widget.iife.js`) alive; the deploy (next step) mirrors the store into `dist/sdk/`. The script re-hashes the shipped bytes against the shipped `widget.sri` manifest (fails closed), refuses to change a published version (immutable), and is a no-op on identical bytes (re-dispatch safe).
6. **Deploy**: `release.yml` **dispatches** `deploy-pages.yml` (`workflow_dispatch`) passing the exact tag and watches that run to completion; the callee checks it out, re-runs the suite as the final gate, builds with the `VITE_TRYSTERO_APP_ID` repository variable, mirrors `sdk-pages` into `dist/sdk/` and publishes the site + `badges/tests.json`. A `GITHUB_TOKEN`-triggered `workflow_dispatch` is delivered (the documented exception to the no-recursive-trigger rule), so the pipeline triggers its own deploy with nothing manual.

The run summary links the release PR, the merge commit, the tag and the GitHub Release.

## One-time repository settings (reproduction)

- Default branch: `develop` (Settings → Branches). New PRs and Dependabot base flip automatically; the weekly Audit runs against `develop`.
- Branch protection on `main` (Settings → Branches → Add rule): require a pull request before merging, required approvals **0**, enforce for administrators, no force pushes, no deletions. Zero approvals is what lets the pipeline merge its own release PR; enforced-for-admins is what makes the release PR the only door for everyone.
- Actions PR permission (Settings → Actions → General → Workflow permissions): **"Allow GitHub Actions to create and approve pull requests"** ✅ — without it the pipeline's `gh pr create` fails with "GitHub Actions is not permitted to create or approve pull requests". Keep the default workflow token permission at **read**; the release pipeline scopes its own writes.
- Pages environment policy (Settings → Environments → github-pages → Deployment branches and tags): include **`develop`** (branch) alongside `main` and the `v*` tag pattern — the release pipeline deploys from the `develop` ref, and a policy without it fails the deploy job at startup with no steps.
- No required status checks anywhere: CI is manual (`workflow_dispatch` only), so there is nothing to require.
- Pages and the `VITE_TRYSTERO_APP_ID` repository variable: the #337 prerequisites (Settings → Pages → Source "GitHub Actions"; Settings → Secrets and variables → Actions → Variables).

## Cutting a release (by hand)

```bash
# 1. decide the bump: features merged → minor; fixes only → patch
gh workflow run release.yml -f version=1.3.0   # ref: the default branch
# 2. watch it
gh run list --workflow=release.yml --limit 1
gh run watch <run-id> --exit-status
# 3. validate — checklist below
```

## Agent-operated releases

Any coding agent can run the whole release; the procedure is this document plus the rule in `AGENTS.md` — no tool-specific plumbing.

1. **Version proposal**: if the user did not name a version, compare `develop` against the newest `vX.Y.Z` tag (`git log --oneline vX.Y.Z..origin/develop`) and propose: new features → **minor**, fixes/chore/docs only → **patch**. Confirm with the user before dispatching; an explicit version from the user skips the proposal.
2. **Dispatch**: `gh workflow run release.yml -f version=X.Y.Z`, resolve the run id, monitor to completion (`gh run watch` or polling `gh run view`).
3. **Validate**: run the checklist below — all of it, not a sample.
4. **Report**: version, PR link, merge commit, tag, GitHub Release link, deployment URL, test count, and the checklist table (green/red per item).
5. **On failure**: report the failing step with its log excerpt. Do not retry blindly; do not touch `main`; do not roll back without an explicit user confirmation (see Rollback).

Guardrails (always): never merge to `main` by hand; never `npm version` locally; never create or push tags by hand; never dispatch `deploy-pages.yml` for a *new* version (the pipeline does that) — its manual dispatch is for rollbacks and re-deploys.

## Monitoring a run

`gh run watch <id>` streams it; a run takes a few minutes (two full suites + build + deploy). The Actions run page shows the phases as steps: pre-flight → bump → release PR → tag/release → deploy.

## Post-deploy validation checklist

- [ ] The deploy-pages run resolved **exactly** `vX.Y.Z` (its "Resolve" step log).
- [ ] The build log's `appId baked into this bundle:` line shows the production swarm value — never the vitest fixture `gritos-app-v1` (issue #325).
- [ ] The site boots at https://juliangt.github.io/gritos/ (HTTP 200, app markup).
- [ ] The offline shell registers: service worker scope under `/gritos/`; the update toast appears on the *next* visit after a new deploy.
- [ ] Two tabs of the deployed site join the same room and discover each other.
- [ ] https://juliangt.github.io/gritos/badges/tests.json serves the deployed build's passed-test count.
- [ ] The README "stable" badge resolves to `vX.Y.Z` (it follows the newest tag).
- [ ] `https://juliangt.github.io/gritos/sdk/X.Y.Z/widget.iife.js` serves HTTP 200, `widget.sri` sits beside it, and the manifest's sha384 line matches the served bytes (the version-pinned embed the docs promise — issue #468).
- [ ] `package.json` reads the new version on **both** `origin/main` and `origin/develop` (the bump travels via the release merge; at rest the branches never diverge in version).

## Rollback

Deploy the previous tag — one dispatch, nothing deleted:

```bash
gh workflow run deploy-pages.yml -f tag=v1.2.0
```

The `tag` input is validated (`^v[0-9]+\.[0-9]+\.[0-9]+$`) and must exist. Empty input deploys the newest tag. When an agent operates the release, it proposes the rollback and executes it only after explicit user confirmation — production is never rolled back silently.

## Mid-run failure recovery

The pipeline is atomic in phases: everything before the bump (pre-flight, suite) mutates nothing, and everything from the bump onward is recoverable. If a run dies between the bump and the deploy, the repository is left with a **half-cut release** — the version bump on `develop` (and, past the merge, on `main` with the tag/Release possibly missing). Two documented ways out, both used for real during the issue #361 dry-runs:

- **Finish by hand** (when the tag and GitHub Release are missing but `main` already carries the release merge): tag the merge commit (`git tag -a vX.Y.Z <merge-sha> && git push origin vX.Y.Z`), publish the notes (`gh release create vX.Y.Z --target <merge-sha> --generate-notes`), and dispatch the deploy (`gh workflow run deploy-pages.yml -f tag=vX.Y.Z`). This is exactly the rollback path doing double duty.
- **Revert and re-dispatch** (when the bump is orphaned on `develop` and nothing is merged): restore the two version files from `main` on a branch, PR into `develop`, merge, then dispatch the release again. The revert travels by PR like any other change — direct pushes to the default branch carry the verified-signature ruleset (see Design notes).

Diagnose which state you are in from the run's step list: pre-flight red (suite **or** SDK build gate) → nothing happened, just re-dispatch; bump red → nothing happened; PR/merge red → the bump is orphaned on `develop`; tag/release red → `main` already carries the merge; store publish red → the tag and Release exist, `main` carries the merge, and only the store is missing the version — finish by hand: check out the tag, `npm run build:sdk`, `node scripts/publish-sdk-pages.mjs --version X.Y.Z` (a version already on the store with identical bytes is a no-op), then dispatch the deploy (`gh workflow run deploy-pages.yml -f tag=vX.Y.Z`); deploy red → everything is cut and stored, only the deploy is missing.

## Hotfixes

The one exception to "everything merges to develop" — the *branch* starts at `main`:

```bash
git checkout main && git checkout -b fix/something   # from main, NOT develop
# … fix … → PR into main (human-reviewed) → merge
# bump the patch version on main, tag it, then:
gh workflow run deploy-pages.yml -f tag=vX.Y.Z
git checkout develop && git merge main               # mandatory resync
```

The final `main → develop` merge is not optional: without it, the next pipeline release (which merges `develop → main`) would **drop the fix**. Hotfix automation is a deliberate non-goal for now (issue #361, out of scope).

## Design notes

- **Why the deploy is dispatched, not called or tag-triggered**: events triggered by `GITHUB_TOKEN` never start other workflows **except** `workflow_dispatch`/`repository_dispatch` — so a tag-push trigger would never fire for a pipeline-pushed tag, and `workflow_call` turned out to be unusable too: under a callee, the Pages artifact client cannot see artifacts uploaded in that same run (deterministic — CI runs 48892809281 and 48894667337). Dispatch mode ships every time, and the release job watches the dispatched run, failing if it fails.
- **Why the bump commit comes from the API**: the repo's `Standard` ruleset requires **verified signatures** on the default branch, which now includes `develop`. Git commits made in the runner are unsigned and would be rejected on push; commits created via the REST API are signed by GitHub (like Dependabot's). The ruleset targets branches only, so the annotated release tag is unaffected.
- **Serialization**: `release.yml` runs under `concurrency: release` (one release at a time); `deploy-pages.yml` keeps `concurrency: pages` (one deploy at a time — direct dispatches included; pipeline deploys are serialized transitively).
- **Permissions**: the pipeline's `contents: write` covers the bump commit and the tag push, `pull-requests: write` opens and merges the release PR, and `pages: write` + `id-token: write` exist only because a caller's permissions are the ceiling for a `workflow_call` callee. The hygiene test (`tests/dependabotHygiene.test.ts`) pins all of this.
- **Pre-flight vs deploy gate**: the suite runs on `develop` before the cut and again on the tag at the deploy. The only delta between the two runs is the version bump, so a green pre-flight makes the deploy gate green too — the second run is belt and braces, and it is the one that feeds `badges/tests.json`.
- **The deploy-pages artifact race**: `actions/deploy-pages` resolves the artifact exactly once and can lose a race against the just-finished upload ([actions/deploy-pages#451](https://github.com/actions/deploy-pages/issues/451)). During the issue #361 dry-runs the v5 Twirp listing went **blind for hours** (REST saw the artifact, the action did not — 7+ failed deploys across both invocation modes), so the repo temporarily pins `actions/deploy-pages@v4.0.5`, whose octokit REST lookup kept working (proven: it shipped the blocked release on its first attempt). The deploy job still retries up to four times with growing sleeps and never re-uploads; the pin is a bridge until upstream #455 ships — Dependabot will keep proposing v5, hold it until then.
- **DM test flake**: `tests/roomManagerDm.test.ts`'s `until()` helper has been undershot repeatedly in CI (issue #339 raised it to 15 s, then 45 s; two more undershoots during these dry-runs raised it to 75 s) — the pipeline runs the suite twice per release, doubling the exposure. A deterministic fake-timer rewrite of the resend-engine tests is the real fix and is a separate concern.
- **The `sdk-pages` store branch (issue #468)**: a machine-owned, append-only artifact branch — `release.yml` is its only writer (the same single-writer discipline as `main`), deploys only read it. A Pages deploy replaces its whole artifact, so per-version embed URLs (`/gritos/sdk/<version>/…`) must accumulate somewhere durable or every pinned embed would 404 on the next release; the branch is that place. Unsigned runner commits are accepted there: the `Standard` ruleset requires verified signatures on the default branch only. The deploy never rebuilds the SDK — it mirrors the store after the SPA build, and the copy step skips on checkouts of tags that predate the script (the `v1.3.0` rollback path). The SDK artifacts are identical whether built pre-bump or on the tag: the widget bundle embeds no version string. The branch itself is guarded by the **`sdk-pages-guard` ruleset** (active, no bypass actors): `deletion` and `non_fast_forward` are blocked on `refs/heads/sdk-pages` while plain fast-forward pushes stay open, so pipeline writes are unaffected and deleting or rewriting the store becomes a deliberate act of editing the ruleset first. Losing the store would not touch the live site — the next deploy would ship green but without `sdk/` (the tolerant copy step) — and each version is restorable by hand: check out its tag, `npm run build:sdk`, `node scripts/publish-sdk-pages.mjs --version X.Y.Z`.
