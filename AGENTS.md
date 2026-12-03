# PeerNotes — instructions for agents

Short version of [`docs/developers/workflow.md`](docs/developers/workflow.md), for AI coding agents. Follow it.

## Before any feature work

1. Read the relevant pages in `docs/` (start at `docs/README.md`).
2. Check `docs/developers/test-baseline.md` to know what currently passes.

## While working

- **Small fixes go straight to a pull request.** For a larger feature or a behaviour change, agree the approach in an issue first (the feature request template).
- **One change at a time**, on its own git branch. Keep edits scoped to what the change needs.
- **UI changes include screenshots** (or a short recording) in the pull request.
- **Shared code lives in `packages/*`.** The apps import it by package name (`@peernotes/core`, `@peernotes/shared`, `@peernotes/editor`); there are no copies to sync.
- **Every behaviour change or fix gets a test.** Bug fixes get a regression test.
- A change that alters existing behaviour must say so in its pull request description.

## Before reporting done

- Run `npm test` at the repo root. It must pass with no new failures vs `docs/developers/test-baseline.md`.

## Commits and PRs

- Sign off every commit (`git commit -s`); the project uses the DCO.
- PR titles are Conventional Commits, for example `fix(core): ignore duplicate invite claims`.
- Run `npm run lint` and `npm test` before opening a PR.
- `LEFTHOOK=0 git commit ...` skips the pre-commit hook; use it only in emergencies.

Details are in [`CONTRIBUTING.md`](CONTRIBUTING.md).
