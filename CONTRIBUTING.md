# Contributing to PeerNotes

Thank you for helping. This page gets you from a fresh clone to a pull request.
The short version:

1. Set up in five minutes ([below](#five-minute-setup)).
2. Small fix? Go straight to a pull request. Feature or behaviour change? Open
   an issue first so we can [agree the approach](#what-needs-an-issue-first).
3. Run the [checks CI runs](#before-you-open-a-pull-request), sign off your
   commits (`git commit -s`), and open the pull request.

Please read the [Code of Conduct](CODE_OF_CONDUCT.md) first. To report a
security problem, do **not** open an issue; follow [SECURITY.md](SECURITY.md).
For questions, see [SUPPORT.md](SUPPORT.md) or ask in
[Discussions](https://github.com/Hemant5harma/PeerNotes/discussions).

## Contents

- [Ways to contribute](#ways-to-contribute)
- [Five-minute setup](#five-minute-setup)
- [Architecture in one minute](#architecture-in-one-minute)
- [What needs an issue first](#what-needs-an-issue-first)
- [Tests](#tests)
- [Before you open a pull request](#before-you-open-a-pull-request)
- [Code style and linting](#code-style-and-linting)
- [Commits and pull requests](#commits-and-pull-requests)
- [AI-assisted contributions](#ai-assisted-contributions)
- [Platform guides: Android, server, release builds](#platform-guides)
- [Documentation](#documentation) · [Licence](#licence)

## Ways to contribute

- **Report a bug** or **suggest a feature** with the issue forms.
- **Review code**, especially sync, encryption and pairing in `packages/core`.
  A test that proves a bug, or a plain "I don't understand why this is safe",
  is a valuable contribution.
- **Improve the docs**: user guides, developer docs, the
  [threat model](docs/security/threat-model.md).
- **Pick up an issue** labelled `good first issue` or `help wanted`.
- **Review** open pull requests and feature requests.

## Five-minute setup

You need **Node.js 24** and **npm 10 or newer** (CI uses Node 24, `.nvmrc` pins
it and the server requires it), and **Git**. No node-gyp toolchain is needed;
native addons ship prebuilds.

```bash
git clone https://github.com/Hemant5harma/PeerNotes.git
cd peernotes
npm ci                         # every workspace, one lockfile
cd apps/desktop && npm start   # run the desktop app
```

To try sync on one machine, start a second desktop instance with its own
profile: `npm run start:b` in `apps/desktop`.

`npm ci` also runs the mobile workspace's `prepare` script, which generates the
mobile editor bundle (`apps/mobile/src/generated/editorHtml.ts`, gitignored). If
you install with `--ignore-scripts`, run `npm run prepare -w peernotes-mobile`
once.

The mobile app pins `typescript` 6.0.3 (Expo SDK 58 requires it) while every
other workspace uses 5.9.3. This is deliberate: npm keeps a separate copy for
`apps/mobile`, and `check-versions` does not compare TypeScript.

## Architecture in one minute

- **`packages/core`** is the sync engine. A **space** is an encrypted
  [Autobase](https://github.com/holepunchto/autobase): every device appends
  events to its own log, and each device builds the same view from them
  (`lib/apply.js`). Note bodies are [Yjs](https://yjs.dev) documents. Devices
  find each other on the Hyperswarm DHT. The engine is CommonJS and runs in
  Node (desktop, server) and Bare (Android).
- **`apps/desktop`** (Electron) and **`apps/mobile`** (Expo, with a Bare
  worklet) run the engine in a background process and talk to it over JSON-RPC.
- **`packages/editor`** is the CodeMirror 6 editor both apps use; Android hosts
  it in a WebView. **`packages/shared`** holds design tokens, themes, settings
  and other TypeScript shared by both UIs.
- **`packages/mcp`** is the local MCP server; **`packages/server`** is the
  optional always-on peer.

```
packages/
  core/     sync engine (spaces, Yjs, search, attachments): CommonJS, runs in Node and Bare
  editor/   CodeMirror 6 editor, Markdown renderer, WebView bridge
  shared/   design tokens, theme and settings schemas, search parser, shortcuts (TypeScript)
  mcp/      local MCP server for AI assistants
  server/   headless always-on peer (peernotes-server CLI; Docker and systemd)
apps/
  desktop/  Electron (Windows, macOS and Linux)
  mobile/   Expo (Android) with a Bare worklet that hosts the engine
docs/       user, self-hosting, developers, security, adr
scripts/    repository tooling
```

The apps import `@peernotes/core`, `@peernotes/shared` and `@peernotes/editor` by
package name; there are no copies and no sync scripts. Shared code is edited in
`packages/*`. The full picture is in [architecture](docs/developers/architecture.md).

## What needs an issue first

**Straight to a pull request:** typos, documentation fixes, small bug fixes with
a regression test, and dependency bumps.

**Open an issue first** (use the feature request template): new features and
anything that changes how the app behaves. Describe the problem and the approach
you have in mind; a maintainer replies, and once the approach is agreed you can
build it. When unsure, ask in the issue.

While you build:

1. **One change per branch**, one concern per pull request. A change that alters
   existing behaviour says so in the pull request description.
2. **UI work includes screenshots** or a short recording in the pull request.
3. **Test** (next section) and update the docs when behaviour, commands or
   settings change.

## Tests

- **Every behaviour change or fix gets a test.** A bug fix gets a regression
  test that fails before the fix and passes after.
- `npm test` at the repository root must pass with no new failures against
  [`docs/developers/test-baseline.md`](docs/developers/test-baseline.md), which
  also lists the few tests known to be flaky under heavy load.
- Never hand-edit generated files. Code shared between apps lives in
  `packages/*`.

Run one area while you work:

```bash
npm run test:core         # unit, integration (testnet), convergence, sharing, attachments, search
npm run test:editor       # live-preview scan and WebView bridge
npm run test:shared       # search parser, shortcuts, themes
npm run test:mcp          # MCP client round trip
npm run test:server       # server peer
npm run test:desktop      # desktop
npm run test:mobile       # mobile
```

The core suite takes several minutes; the full `npm test` takes longer.

## Before you open a pull request

These are the checks CI runs (`.github/workflows/ci.yml`). Run them from the
repository root:

```bash
npm run lint              # ESLint: errors fail, warnings do not
npm run lint:banned       # no native dialogs, unrouted mobile screens or jargon in mobile copy
npm run typecheck         # every workspace
npm test                  # every suite; it does not stop at the first failure
npm run links:check       # relative Markdown links
npm run check-versions    # pinned versions agree across workspaces
npm run licenses:check    # dependency licences, home paths and placeholders
```

A pull request with a failing check is not merged.

## Code style and linting

- `.editorconfig` sets UTF-8, LF line endings, two-space indentation, a final
  newline and no trailing whitespace; most editors pick it up.
- `npm run lint` runs ESLint (flat config in `eslint.config.mjs`: JavaScript
  and TypeScript recommended rules, `react-hooks` for the React code). Errors
  fail CI; warnings do not, they list code that has not been cleaned up yet
  (the "ratchet" list in `eslint.config.mjs`). New code should add none. An
  empty `catch {}` is an error in any file not on the ratchet list: put a short
  comment in the block saying why ignoring the error is safe.
- **Comments** explain why, not what: a hidden constraint, a subtle invariant
  or a workaround. Point at the doc or issue that explains a non-obvious decision.
- **Formatting.** The code is written in a "no semicolons, single quotes, no
  trailing commas" style, and `.prettierrc.json` encodes it (`npm run format`
  and `npm run format:check`). Prettier is enforced: `npm run format:check` runs in CI and in the pre-commit hook, so run `npm run format` before you push. The repository was formatted once, when it was first published.
- **Git hooks.** `npm install` installs a [lefthook](https://lefthook.dev)
  pre-commit hook (`lefthook.yml`) that checks formatting with Prettier and runs ESLint on the staged files. It is skipped in CI. Skip it for one command with
  `LEFTHOOK=0 git commit ...` (or `git commit --no-verify`); remove it with
  `npx lefthook uninstall`. Hooks live in the shared git directory, so a
  second worktree of the same clone uses them too.

## Commits and pull requests

### Conventional Commits

Use [Conventional Commits](https://www.conventionalcommits.org/): `type(scope):
summary`, for example `fix(core): ignore duplicate invite claims`. Common types
are `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `build` and `ci`; common
scopes are `core`, `desktop`, `mobile`, `server`, `mcp`, `editor`, `shared`,
`docs`. Mark breaking changes with `!` and explain them in the
body. Keep the summary short, in the imperative, and under about 72 characters.

**CI checks the pull request title** against this format (types `feat`, `fix`,
`docs`, `chore`, `build`, `ci`, `refactor`, `test`, `perf`, `revert`; the scope and
the `!` are optional; a non-empty summary after `: `). When a pull request is
squash-merged, its title becomes the commit message, so that is what has to be
right. GitHub's default `Revert "..."` title needs renaming to `revert: ...`. To
check a title locally: `node scripts/check-pr-title.mjs "fix(core): ignore duplicate invite claims"`.

### Sign off every commit (DCO)

PeerNotes uses the [Developer Certificate of Origin](https://developercert.org)
(DCO) instead of a contributor licence agreement. By signing off a commit you
certify that you wrote the change or have the right to submit it under the
project's licence, [Apache-2.0](LICENSE). Add the sign-off with `-s`:

```bash
git commit -s -m "fix(core): ignore duplicate invite claims"
```

This appends a line `Signed-off-by: Your Name <you@example.com>` using your Git
`user.name` and `user.email`. Use a real name or a handle you are willing to be
publicly associated with, and an address you control (a GitHub `noreply` address
is fine). Forgot? Fix the last commit with `git commit --amend -s --no-edit`, or
a branch with `git rebase --signoff main`, then force-push your branch.

**CI checks every commit in a pull request** (merge commits are exempt) for a
`Signed-off-by: Name <email>` line and fails the pull request if one is missing.
To check locally: `node scripts/check-dco.mjs main HEAD`.

### Pull request expectations

- Fork the repository and branch from `main`. Fill in the pull request template.
- Link the issue. One concern per pull request; keep the
  diff focused.
- Explain **what** and **why**; note anything reviewers should look at closely,
  especially security-relevant code (pairing, keys, authorization, MCP).
- Tests added or updated, and `npm test` passing with no new failures against
  the baseline.
- UI changes include screenshots or a short recording.
- Docs updated when behaviour, commands or settings change.
- No secrets, personal paths, personal names or generated artefacts in the diff.
- Files you copy from elsewhere keep their upstream licence notice, and must be
  compatible with Apache-2.0.
- Be patient and kind in review. Maintainers are volunteers; we aim to respond
  within a week.

## AI-assisted contributions

Most of the existing code was written with AI assistants under human review
(see the README section "How this project was built: mostly with AI"). Reviews
that question that code are especially welcome: a test that proves a bug, a
simpler version of a complicated function, or a plain "I don't understand why
this is safe" on an issue.

AI assistants are welcome as tools, and the repository ships
[`AGENTS.md`](AGENTS.md) and [`CLAUDE.md`](CLAUDE.md) for them. The rules are
the same as for any other contribution:

- **The human who submits the pull request is responsible for it.** You must
  understand the change, have read every line, run the tests, and be able to
  explain and maintain it.
- **You sign off the commits** (DCO). Only certify code you have the right to
  submit under Apache-2.0; do not submit output that reproduces material under
  an incompatible licence.
- Do not paste secrets, private notes or personal data into an AI tool.
- Disclose substantial AI assistance in the pull request description. Low-effort,
  unreviewed generated pull requests will be closed.

## Platform guides

### Desktop installers

`npm start` and `npm run start:b` in `apps/desktop` build the MCP bundle and the
renderer first. To build an installer: `npm run dist` (Windows, NSIS, per user)
or `npm run dist:linux` (on a Linux host).

### Android

You need Android Studio with the SDK and platform tools, **JDK 17**,
`ANDROID_HOME`, `adb`, and an arm64 device (an emulator is fine for UI only).

```bash
cd apps/mobile
npm run android    # bundles the Bare backend and editor, builds and installs a dev build
adb logcat -s bare # watch the backend log
```

`npm run prepare:android -w peernotes-mobile` (bundle the Bare backend, link the
native addons, build the editor) runs as the first step of `npm run android`,
`npm run apk:release` and `npm run prebuild`.

### Android release APK

Built locally, no Expo account and no EAS:

```bash
cd apps/mobile
npm run prepare:android   # bundle the Bare backend, link native addons, build the editor
npx expo prebuild --platform android --clean
cd android && ./gradlew assembleRelease   # Windows: .\gradlew.bat assembleRelease
```

The APK is written to `android/app/build/outputs/apk/release/app-release.apk`.
On Windows, `npm run apk:release` (after `prebuild`) is a shortcut for the
bundling and Gradle steps.

**Signing.** Create a release keystore once and keep it **outside** the
repository:

```bash
keytool -genkeypair -v -keystore peernotes-release.jks -alias peernotes -keyalg RSA -keysize 4096 -validity 10000
```

Point the build at it via `apps/mobile/android/keystore.properties`
(`storeFile` is the absolute path to the `.jks`):

```properties
storeFile=C:/keys/peernotes-release.jks
storePassword=…
keyAlias=peernotes
keyPassword=…
```

The file is gitignored; never commit it. Without it, release builds fall back to
the debug key, which is fine for testing only. Back the keystore up: losing it
means users cannot receive updates. Official signing keys and store credentials
are held by the maintainers and are not part of this repository.

### Server peer

From a checkout, without installing anything:

```bash
node packages/server/bin/peernotes-server.mjs --help
node packages/server/bin/peernotes-server.mjs init --data ./tmp-server-data
```

See the [server guide](docs/self-hosting/server.md) for linking, Docker and
systemd. To build the release bundle: `npm run pack:server`. How releases are
made is in [releasing](docs/developers/releasing.md).

## Documentation

User guides live in `docs/user/`, self-hosting in `docs/self-hosting/`,
developer docs in `docs/developers/`, the security model in `docs/security/`
and decision records in `docs/adr/`. [`docs/README.md`](docs/README.md) is the
index. `npm run links:check` verifies relative links.

## Licence

By contributing you agree that your contribution is licensed under the
[Apache License 2.0](LICENSE), as certified by your DCO sign-off. The
PeerNotes name and logo are covered by [TRADEMARKS.md](TRADEMARKS.md), not by
the licence. Governance and how to become a maintainer: [GOVERNANCE.md](GOVERNANCE.md).
