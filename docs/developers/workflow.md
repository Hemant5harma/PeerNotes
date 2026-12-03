# PeerNotes workflow

How we plan, build, and ship changes to PeerNotes. This workflow applies to humans and AI agents alike.

## Where things are

| What                | Where                                                          | Notes                                                                |
| ------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------- |
| What the app does   | [`docs/user/`](../user/) and [`docs/developers/`](.)           | User guides and the developer pages for each area.                   |
| What passes         | [`docs/developers/test-baseline.md`](test-baseline.md)         | Tests that are green right now. CI enforces "no new failures".       |
| Open manual checks  | [`docs/developers/manual-checks.md`](manual-checks.md)         | Device, release and design checks that automated tests cannot cover. |
| Security properties | [`docs/security/threat-model.md`](../security/threat-model.md) | Update it when a change touches keys, pairing, authorization or MCP. |

## From idea to merge

### 1. Pick the size of the change

- **Small fixes** (a bug, a typo, a clear improvement) go straight to a pull request.
- **Larger features and behaviour changes** start with an issue, using the feature request template, so we agree the approach before code is written. A maintainer replies; once the approach is agreed, build it.

### 2. Build

- One change at a time, on its own git branch.
- Keep the change focused: one concern per pull request.
- UI changes include screenshots or a short recording in the pull request.

### 3. Test

- Every behaviour change or fix comes with a test. A bug fix needs a regression test that fails before the fix and passes after.
- Root `npm test` must pass with no new failures compared with `docs/developers/test-baseline.md`. CI enforces this.
- Run `npm run lint` before opening a pull request.

### 4. Open the pull request

- Sign off every commit (`git commit -s`); the project uses the DCO.
- The PR title is a Conventional Commit, for example `fix(core): ignore duplicate invite claims`.
- Link the issue, update the user docs, and say so in the description when the change alters existing behaviour.

## Rules

- **Shared code lives in `packages/*`.** `packages/core`, `packages/shared` and `packages/editor` are the single source of truth; the apps import them by package name, so there is nothing to copy or sync.
- **Bug fixes add a regression test.**
- **Behaviour changes must be declared** in the pull request description.
