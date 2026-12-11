# Agent instructions

## CI workflow is manual-only — do not change this

`.github/workflows/ci.yml` triggers **only** on `workflow_dispatch` (manual runs from the GitHub Actions tab or via `gh workflow run CI`).

**Do not re-add `push`, `pull_request`, or any other automatic trigger.** This is an intentional team decision, not an oversight or something left half-finished. It applies even if you are "restoring" or "fixing" the workflow: keep the trigger list exactly as `on: workflow_dispatch` alone.

If a task seems to require automatic CI runs, flag it to the user instead of silently adding triggers back.

## Branching & releases

- **Branching**: all new work branches off and PRs into **`develop`** (the default branch). **`main`** is the production mirror: it receives only release-merge commits made by the release pipeline (`.github/workflows/release.yml`) and documented hotfixes. Never merge to `main` by hand, never run `npm version` by hand, never create or push release tags by hand.
- **Releases are agent-operated**: when the user asks for a release, follow **`docs/release.md`** — propose or accept the version, dispatch `release.yml` with it, monitor the run to completion, run its post-deploy validation checklist, and report the PR/tag/release/deployment links. A failing deploy is reported with logs; a rollback (`deploy-pages.yml` with the previous `tag`) is **proposed** and only executed after explicit user confirmation. The procedure is harness-agnostic: this rule plus `docs/release.md` is the whole contract, for any coding agent.
- **Hotfixes** are the only manual path into `main`: branch from `main`, PR into `main`, deploy via `deploy-pages.yml` with its `tag` input, then immediately merge `main → develop` (see `docs/release.md`).
- **This section's automation is approved policy.** Automating the deploy and release workflows is deliberate (issue #361) — it does **not** relax the rule above: `ci.yml` stays `workflow_dispatch`-alone.

## Language: everything user-facing is in English

All written artifacts — issues, PRs (title, description, review comments), commits, code comments, documentation, changelog entries, label names — are written in **English**, regardless of the language used in conversation. Conversations with the user may be in any language; everything that ends up in the repository or on GitHub is English.

## Commit messages: Conventional Commits

Follow the [Conventional Commits](https://www.conventionalcommits.org/) spec: `type(scope): description` (e.g. `feat(i18n): add language picker`, `fix(p2p): handle peer disconnect`, `docs: update AGENTS.md`). Use the imperative mood and keep the subject in English. Common types: `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `ci`, `perf`.

## Issue workflow: atomic tasks, one PR per feature

- Break every issue down into **atomic tasks** — each one independently completable and reviewable.
- Work tasks with **one subagent per task**, keeping each task's changes scoped and isolated.
- **One PR per feature (per issue), not per task**: a single PR containing the issue's tasks in order. Do not open one PR per task, and do not batch multiple issues into a single PR.
- **Commits are per task**: at least one commit per task — more are fine when it aids review — each following Conventional Commits, e.g. `feat(i18n): sealed-room copy (issue #294, task 3)`.
- On every PR, **run the e2e tests** (if the project has no dedicated e2e suite yet, run the closest end-to-end validation available: full lint + test + build, plus a manual smoke check of the affected behavior).
- **Fix anything the checks surface** before review.
- Finally, **contrast the PR against its issue**: verify every acceptance criterion in the issue is covered by the PR, and flag anything missing or out of scope.
