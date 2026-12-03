# ADR 0001: Build sync on the Holepunch stack

Status: Accepted

_Reconstructed after the fact from the code and the docs. The alternatives that
were weighed at the time were not recorded._

## Context

PeerNotes must sync notes between a person's own devices, and with other people,
with no PeerNotes cloud and no account, and with end-to-end encryption. That
needs, at once:

- finding another device on the internet without a central server, including
  through NATs;
- encrypted connections between devices;
- a log that several devices can append to concurrently and that converges to
  the same state on every device regardless of arrival order;
- encryption at rest of that log with a per-space key, and a way to add and
  remove writers;
- storage for larger binary files;
- one implementation that runs on desktop (Node, Electron) and on Android.

## Decision

Use the Holepunch peer-to-peer libraries, pinned to exact versions in
`packages/core/package.json`:

- **Hyperswarm / HyperDHT** for discovery and hole-punched, Noise-encrypted
  connections.
- **Corestore and Hypercore** for append-only, signed, replicated logs.
- **Autobase** for multi-writer linearisation, writer admission and encryption of
  a space's cores (`encrypt: true` with a per-space key). Each space is one
  Autobase.
- **Hyperbee** for the deterministic key-value view that `apply` builds from the
  log.
- **Hyperblobs** for attachment bytes.
- **blind-pairing** and **protomux** for invites and for the account, pairing and
  presence channels that share a connection.
- **sodium-native** and **hypercore-crypto** for the cryptographic primitives.

## Consequences

- No server is required. A device can sync with any other device it can reach;
  an optional self-hosted server is just another device
  ([server guide](../self-hosting/server.md)).
- The same JavaScript engine runs on Node and on Bare
  ([ADR 0003](0003-bare-worklet-on-mobile.md)).
- Convergence is deterministic: every device applies the same events through
  the same `apply` function, which also authorizes them
  ([threat model](../security/threat-model.md), section 7).
- Autobase limits shape the design: at most five indexer devices per space
  (`MAX_INDEXERS`), and a device removed from a space cannot be made to forget
  what it already holds.
- The ecosystem is smaller and less audited than mainstream alternatives, and
  its APIs change. Versions are pinned and upgrades are deliberate. Key
  properties (Noise handshake, block encryption) are inherited, not verified, by
  this project.
- Not everything is covered by Autobase's encryption: attachment bytes live in
  separate Hyperblobs cores, encrypted with their own key derived from the space
  key, and per-space keys are plain files on disk (see the threat model, gap G1).
- Discovery is public: peers and DHT nodes see IP addresses and hashed topics
  (threat model, section 9).
- Native addons (`sodium-native` and others) mean platform prebuilds matter for
  packaging.
