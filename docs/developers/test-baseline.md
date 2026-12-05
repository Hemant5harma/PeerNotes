# Test Baseline

This file records what passes today. CI (`.github/workflows/ci.yml`) and the root
`npm test` are wired to it. Measured with Node 24.11.0 and npm 11.6.1 on Windows 11 x64.

## Results

`npm test` runs `test:release-manifest`, then every suite in `scripts/test-all.js`
in the order below, and does not stop at the first failure. All suites pass.
A duration of "—" means a few seconds or less.

| Suite                     | Root command                                             | Result | Counts                                                                     | Duration |
| ------------------------- | -------------------------------------------------------- | ------ | -------------------------------------------------------------------------- | -------- |
| release-manifest          | `npm run test:release-manifest`                          | PASS   | 9 tests                                                                    | —        |
| core                      | `npm run test:core`                                      | PASS   | 62 test files, each in its own process                                     | ~840s    |
| shared                    | `npm run test:shared`                                    | PASS   | —                                                                          | —        |
| editor                    | `npm run test:editor`                                    | PASS   | —                                                                          | —        |
| mcp                       | `npm run test:mcp`                                       | PASS   | —                                                                          | 12s      |
| server                    | `npm run test:server`                                    | PASS   | —                                                                          | ~170s    |
| pack-server               | `npm run test:pack-server`                               | PASS   | bundle ships root manifest + lockfile, manifest-only editor/desktop/mobile | —        |
| install-server-static     | `npm run test:install-server-static`                     | PASS   | —                                                                          | 10s      |
| desktop                   | `npm run test:desktop`                                   | PASS   | —                                                                          | 41s      |
| mobile                    | `npm run test:mobile`                                    | PASS   | runs the mobile workspace `test` script: all 22 `test:*` steps             | ~125s    |
| typecheck                 | `npm run typecheck`                                      | PASS   | all workspaces                                                             | ~220s    |
| lint                      | `npm run lint`                                           | PASS   | 0 errors; warnings are allowed                                             | 61s      |
| lint:banned               | `npm run lint:banned`                                    | PASS   | no native dialogs, unrouted mobile screens or jargon in mobile copy        | —        |
| wiring                    | `npm run test:wiring`                                    | PASS   | 8 tests, including "root test:mobile runs every mobile test:* script"      | —        |
| check-versions            | `npm run check-versions`                                 | PASS   | —                                                                          | —        |
| links:check               | `npm run links:check`                                    | PASS   | —                                                                          | —        |
| test:licenses             | `node --test scripts/test/licenses.test.mjs`             | PASS   | —                                                                          | 64s      |
| test:brand                | `node --test scripts/test/brand-assets.test.mjs`         | PASS   | —                                                                          | —        |
| test:gen-release-manifest | `node --test scripts/test/gen-release-manifest.test.mjs` | PASS   | —                                                                          | —        |
| test:versions             | `node --test scripts/test/check-versions.test.mjs`       | PASS   | —                                                                          | —        |
| test:links                | `node --test scripts/test/check-links.test.mjs`          | PASS   | —                                                                          | —        |
| test:pr-title             | `node --test scripts/test/check-pr-title.test.mjs`       | PASS   | —                                                                          | —        |
| test:dco                  | `node --test scripts/test/check-dco.test.mjs`            | PASS   | —                                                                          | —        |
| test:release-checksums    | `node --test scripts/test/release-checksums.test.mjs`    | PASS   | —                                                                          | —        |
| test:release-links        | `node --test scripts/test/release-links.test.mjs`        | PASS   | —                                                                          | —        |
| test:install-scripts      | `node --test scripts/test/install-scripts.test.mjs`      | PASS   | PowerShell cases skip when `powershell` is not on PATH                     | ~77s     |
| test:workflows            | `node --test scripts/test/workflows.test.mjs`            | PASS   | —                                                                          | —        |

`npm run licenses:check` runs in CI as a separate step.

**Skipped by design** (not a failure): `apps/desktop` `npm run test:startup-renderer`
(launches an Electron GUI window). It is excluded from the root `npm test` and CI.

## Known failures

None.

### Known flaky (intermittent, not counted as a regression)

Each of these has failed only under heavy machine load during a full root `npm test`
and passes when run alone. Re-run the file once before treating it as a failure; if
it fails again, investigate.

- **`packages/core/test/remote-update.test.js`**: "note.remoteUpdate: emitted for
  remote note updates only" can read the remote note text before it has synced.
- **`packages/core/test/account.test.js`**: "a writable timeout rolls back a paired
  link and retry succeeds" uses a 50 ms writable timeout and can end with an
  unhandled `JOIN_TIMEOUT` (`Writable timeout`, `core.js` `_joinSpace`).
- **`packages/core/test/live.test.js`**: "delivery, subscriptions, ephemeral state,
  duplicates and durable catch-up on real cores" can miss a live frame under load.
- **`packages/server/test/runtime.test.mjs`**: `linkServerDir` can time out
  (`waitFor timed out`) when the desktop does not see the server's `link.request`
  within 60 s.

Note: `noteCreateText` costs about 35 ms per note (linear, measured at N=100–2000).
Not a bug, but a candidate for a performance change.

## Rule

**A change may not add a new failure to this list.** When `npm test` is run at the
repo root, it must produce no new failures relative to this baseline. If a change
introduces a new failure, fix it before reporting done; do not silently grow this list.
