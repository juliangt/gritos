# Agent instructions

## CI workflow is manual-only — do not change this

`.github/workflows/ci.yml` triggers **only** on `workflow_dispatch` (manual runs from the GitHub Actions tab or via `gh workflow run CI`).

**Do not re-add `push`, `pull_request`, or any other automatic trigger.** This is an intentional team decision, not an oversight or something left half-finished. It applies even if you are "restoring" or "fixing" the workflow: keep the trigger list exactly as `on: workflow_dispatch` alone.

If a task seems to require automatic CI runs, flag it to the user instead of silently adding triggers back.

## Language: everything user-facing is in English

All written artifacts — issues, PRs (title, description, review comments), commits, code comments, documentation, changelog entries, label names — are written in **English**, regardless of the language used in conversation. Conversations with the user may be in any language; everything that ends up in the repository or on GitHub is English.

## Commit messages: Conventional Commits

Follow the [Conventional Commits](https://www.conventionalcommits.org/) spec: `type(scope): description` (e.g. `feat(i18n): add language picker`, `fix(p2p): handle peer disconnect`, `docs: update AGENTS.md`). Use the imperative mood and keep the subject in English. Common types: `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `ci`, `perf`.

## Issue workflow: atomic tasks, one PR per task

- Break every issue down into **atomic tasks** — each one independently completable and reviewable.
- Work tasks with **one subagent per task**, keeping each task's changes scoped and isolated.
- When a task is finished, **open a PR for it** (do not batch multiple tasks into a single PR).
- On every PR, **run the e2e tests** (if the project has no dedicated e2e suite yet, run the closest end-to-end validation available: full lint + test + build, plus a manual smoke check of the affected behavior).
- **Fix anything the checks surface** before review.
- Finally, **contrast the PR against its issue**: verify every acceptance criterion in the issue is covered by the PR, and flag anything missing or out of scope.
