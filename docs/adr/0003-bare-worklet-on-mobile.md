# ADR 0003: Run the engine in a Bare worklet on Android

Status: Accepted

_Reconstructed after the fact from the code and the docs. The alternatives that
were weighed at the time were not recorded._

## Context

The sync engine ([ADR 0001](0001-holepunch-stack.md)) is JavaScript that depends
on native addons and Node-style APIs. React Native's JavaScript runtime
(Hermes) does not provide those, and the project wants one engine, not a second
implementation for Android. The Holepunch ecosystem provides **Bare**, a small
JavaScript runtime designed for embedding, and `react-native-bare-kit` to run it
inside a React Native app.

## Decision

Run `@peernotes/core` inside a Bare worklet and talk to it from React Native:

- `apps/mobile/backend/worklet.js` opens `SpacesCore` and answers JSON-RPC
  messages, newline-delimited over the `BareKit` IPC channel. The React Native
  client is `apps/mobile/src/backend.ts`. It is the same dispatcher
  (`createDispatcher`) the desktop uses.
- The worklet is bundled from the workspace at build time with `bare-pack`
  (`npm run bundle:backend`) for `android-arm64` and `android-x64`. Native
  addons are linked with `bare-link` (`npm run link:android`). Both run as part
  of `npm run prepare:android`.
- Where core needs Node built-ins, `package.json` `imports` maps `#fs` and
  `#path` to `bare-fs` and `bare-path` under Bare, and `apps/mobile/backend/imports.cjs`
  stubs `worker_threads` and `node:crypto`.
- A foreground service (Notifee) keeps the worklet alive for background sync;
  it is controlled by a persisted setting
  (see [architecture](../developers/architecture.md)).

## Consequences

- One engine, one set of convergence and migration tests, on desktop, server and
  phone.
- The worklet cannot use Node-only modules. Features that need them are
  unavailable on Android: the Git backup module is replaced by a shim there
  (`#backup`), and Android shows backup status only.
- Builds need the Bare toolchain steps above and platform prebuilds; the target
  devices are arm64 (x64 for emulators).
- Secrets handling is the engine's: no Android Keystore codec is passed to it, so
  the account seed is a file in app-private storage (threat model, gap G2).
- The editor runs in a WebView built from `packages/editor`, separate from the
  worklet; the two meet only through the React Native layer.
