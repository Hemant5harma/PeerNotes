# PeerNotes threat model

Status: describes version 0.1.0 (beta). Written from the code and the
docs; file paths are given so every claim can be checked. Where a statement
could not be confirmed from the code in this repository it says **not
verified** instead of guessing. PeerNotes has not had an independent security
audit.

To report a vulnerability, see [SECURITY.md](../../SECURITY.md).

## 1. What PeerNotes protects, and from whom

PeerNotes is local-first and peer-to-peer. There is no PeerNotes cloud and no
PeerNotes account. Notes live on your devices and replicate directly between
the devices of a **space**. An optional self-hosted server is just another
device of your account ([server guide](../self-hosting/server.md)).

The goals, in order:

1. **Confidentiality of note content** against anyone who is not a member of the
   space: network observers, discovery-network (DHT) nodes, and peers that
   connect but do not hold the space key.
2. **Integrity and authorization**: only current members, within their role,
   can change a space; a malformed or unauthorized event never alters the shared
   view.
3. **Safe pairing**: adding a device or a member needs a short-lived secret and,
   for code pairing, an approval on the inviting device.
4. **A small local attack surface**: the optional AI endpoint (MCP) is
   loopback-only on the desktop and bearer-token protected.

It does **not** try to hide who you talk to (metadata, section 9), protect a
device that is already compromised (section 11), or revoke access that was
already granted (section 8, section 11).

## 2. Assets

| Asset                                          | Where it lives                                                                                      | Notes                                                                                         |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Note content (titles, bodies, version history) | Per-space Autobase cores in the corestore (`<data>/corestore`), encrypted                           | `packages/core/lib/space.js`                                                                  |
| Live note edits                                | In-memory documents and sealed `peernotes/live/1` frames                                            | Signed by the origin writer; section 4                                                        |
| Unsynced local edits                           | `<data>/journal/<localId>.log`                                                                      | Plaintext on disk until committed; same exposure as Known gaps G1                             |
| Attachments (images and files)                 | Per-space Hyperblobs cores (`sp-<id>-blobs` namespace), encrypted                                   | Key derived from the space key; `packages/core/lib/space.js` (`blobsFor`)                     |
| Account seed (the Ed25519 identity seed)       | `<data>/secrets/identity.json`                                                                      | The 24-word recovery phrase **is** this seed (section 5)                                      |
| Space encryption keys                          | `<data>/secrets/<localId>.json`                                                                     | Plain JSON files, see Known gaps G1                                                           |
| Device (swarm) key pair                        | Corestore, key name `hyperswarm`                                                                    | One per device, never shared. Identifies the device on the network                            |
| Invite records                                 | `<data>/invites/<localId>.json`                                                                     | Public key and status of each invite; not the invite secret                                   |
| MCP bearer token                               | Desktop per-assistant OS-encrypted keys or temporary keys. Server `<data>/mcp-token` (0600)         | Section 10                                                                                    |
| Backup key (optional Git backup)               | Personal space setting `backup.key`                                                                 | Decrypts encrypted Git backups, section 7                                                     |
| Release signing key (Ed25519 private key)      | GitHub Actions secret `RELEASE_SIGNING_KEY`; the public keys are built into the apps and the server | Signs every release manifest and channel feed; see "Update integrity" below and Known gaps G6 |

### Update integrity

Every app and the server update themselves from GitHub Releases. The download
channel is not trusted; the release key is:

- Each release publishes a **signed manifest**: the version, the channel, and
  the name, size and **SHA-256** of every file, with a detached Ed25519
  signature made by the release key. Updaters verify that signature with the
  **public keys built into every app and the server**
  (`packages/core/lib/release-keys.js`, a list so keys can rotate) and check
  each downloaded file's SHA-256 before installing; a mismatch deletes the
  file and installs nothing (`packages/core/lib/updates.js`).
- **Android** also enforces the APK signing key: the OS refuses an update that
  is not signed with the key of the installed app, so a forged APK cannot
  replace it.
- **Windows has no Authenticode signing yet** (no certificate), so
  SmartScreen warns on the first install. Updates still verify the signature
  above.

Generating, rotating and revoking the key is described in
[docs/developers/releasing.md](../developers/releasing.md).

## 3. Components and trust boundaries

```mermaid
flowchart LR
  subgraph acct["Your account (trusted: holds the seed)"]
    D1["Desktop / phone"]
    D2["Another device"]
    SRV["Optional self-hosted server\n(a full device)"]
  end
  subgraph space["A shared space"]
    M1["Member devices\n(role: admin / editor / viewer)"]
  end
  NET["Hyperswarm / HyperDHT\n(public network, untrusted)"]
  MCP["Local MCP client\n(AI assistant)"]
  D1 <-->|"encrypted P2P"| D2
  D1 <-->|"encrypted P2P"| SRV
  D1 <-->|"encrypted P2P"| M1
  D1 -.-> NET
  SRV -.-> NET
  MCP -->|"127.0.0.1 + bearer token"| D1
  MCP -->|"HTTPS via your proxy + bearer token"| SRV
```

| Boundary                             | Trust level                                                    | What crosses it                                                                       |
| ------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Devices of one account**           | Fully trusted. They share the account seed and every space key | Space keys, the Personal space, all notes                                             |
| **Members of a shared space**        | Trusted with that space only, limited by role                  | The space's encrypted log and sealed live frames; they hold its key and can read both |
| **Network peers (Hyperswarm / DHT)** | Untrusted                                                      | Only encrypted connections, hashed topics, short-lived pairing messages               |
| **Self-hosted server**               | Trusted like one of your own devices                           | Everything your other devices hold, section 8                                         |
| **Local MCP endpoint**               | Requires a client key and grants, always excludes Private      | Tool calls over HTTP, section 10                                                      |
| **Git backup host** (optional)       | Untrusted for encrypted mode, trusted for readable mode        | Section 7                                                                             |

## 4. Encryption in transit and at rest

### In transit

- Devices connect with **Hyperswarm**, which uses HyperDHT. Every connection is
  a Noise-secured stream (`packages/core/lib/core.js`, `_onConnection`; the
  code relies on the `handshakeHash` that both ends share). The Noise handshake
  and DHT behaviour are implemented upstream by Holepunch libraries and were
  **not audited here**.
- Replication of cores runs inside that stream (`this.store.replicate(conn)`),
  together with Autobase's wakeup protocol (`this.wakeup.addStream(conn)`).
- The account channel (`packages/core/lib/account-manager.js`), code pairing
  (`packages/core/lib/core.js`, `pake.js`) and presence
  (`packages/core/lib/presence.js`) are Protomux channels on the same
  connection. Proofs and confirmations are bound to the connection's handshake
  hash.
- Live note edits use another Protomux channel on that connection,
  `peernotes/live/1` (`packages/core/lib/live.js`).

### Live edit channel

- Frames are sealed with libsodium secretbox under a key derived from the
  space key (`peernotes-live-v1`). Outsiders without that key cannot read or
  inject them.
- Each edit frame is signed by its origin writer. The signature binds the
  protocol, space discovery key, note, writer, sequence and update hash. The
  receiver verifies the signature and the signing key's link to the writer
  core, then checks its own view for an active device and an active person with
  the editor or admin role (`core.js`, `_startLive`). Viewers, removed devices
  and non-members cannot inject accepted edits. Role changes take effect once
  the receiver has applied them. Forwarders cannot alter a signed frame; every
  receiver authorizes the origin, not the forwarder.
- Holders of the space key can read live frames they obtain, including removed
  members (Known gaps G3), exactly as they can read the durable log. Sealing
  does not revoke read access. This is the same read exposure as presence.
- Frames are capped at 256 KiB, with rate limits of 1000 frames/s per connection
  and 60 frames/s per origin writer on each connection. Malformed, oversized
  and excessive frames are dropped without logging note content. The durable
  path still carries edits missed live. Signature-id duplicate suppression
  stops forwarding loops. An id is remembered only after verification and
  authorization, so a forged copy cannot block a genuine frame.
- Live frames are not stored in the durable log or view. Local edits await
  their durable commit in the journal described below.

### At rest

- **Note content.** Each space is an [Autobase](https://github.com/holepunchto/autobase)
  opened with `encrypt: true` and the space's 32-byte `encryptionKey`
  (`packages/core/lib/space.js`, `_open`). Autobase then encrypts the writer
  cores and the view with that key. The cipher and nonce handling are those of
  the pinned `autobase` / `hypercore` versions (`packages/core/package.json`)
  and were **not reviewed here**.
  An engine check found neither the note title nor its body in plaintext. The
  local journal is not covered by core encryption (below).
- **Local journal.** Unsynced edits in `<data>/journal/<localId>.log` are
  plaintext on disk. They are removed after durable commit. Anyone who can
  read the data directory can read them, like the space keys (Known gaps G1).
- **Attachments.** Each space's blob core is encrypted with a key derived from
  the space key (`packages/core/lib/space.js`, `blobsFor`). The apply step accepts
  only attachment records that point at encrypted blobs.
- **Account seed.**
  - Desktop: `secrets/identity.json` is stored in an `enc: 'os'` envelope using
    Electron `safeStorage` (DPAPI, Keychain or libsecret) when the OS keystore
    is available (`apps/desktop/main/main.js`, `packages/core/lib/identity-store.js`).
    If the keystore is unavailable the file stays plain (permissions only).
    A plain v1 file is rewritten encrypted on first load.
  - Server: sealed with libsodium `crypto_secretbox` under a 32-byte key from
    `PEERNOTES_SECRET_KEY`, `--secret-key-file` or `<data>/secret.key`
    (`packages/server/src/secrets-codec.ts`).
  - Android: the code passes **no** keystore codec to the engine
    (`apps/mobile/backend/worklet.js`), so the seed is a plain JSON file in the
    app's private storage. The app sets `allowBackup: false`
    (`apps/mobile/app.json`). `docs/developers/accounts.md` also states that the
    Android Keystore is not used. See Known gaps G2.
- **Space keys** are stored as plain JSON (mode 0600, which has no effect on
  Windows), see Known gaps G1.
- **Device disk encryption** (BitLocker, LUKS, Android file-based encryption)
  is the real protection for everything above; PeerNotes does not replace it.

## 5. Identity, recovery phrase and devices

- The **account seed** is 32 random bytes; the identity is the Ed25519 key pair
  derived from it (`packages/core/lib/account.js`, `identityFromSeed`).
- The **24-word recovery phrase** is that seed encoded as BIP39 English words
  (256 bits of entropy plus an 8-bit checksum), using `@scure/bip39`. There is
  **no passphrase and no key-stretching**: the phrase is the key. Anyone who
  has the 24 words has the account.
- The **account topic** that devices of one account use to find each other is a
  keyed BLAKE2b hash of the seed with a fixed context string
  (`accountTopic`). The raw seed is never used as a topic.
- Devices of an account prove they hold the seed by signing a proof that is
  bound to the encrypted connection's handshake hash, the verifier's fresh
  nonce, and the signer's role (`signProof` / `verifyProof`). A proof cannot be
  replayed on another connection.
- **Restore from the phrase**: the restoring device joins the account topic and
  announces it is restoring. An online device of the account that has verified
  the proof adds the new device's writer and sends the Personal space key
  (`_handleRestoreRequest`). No approval prompt is shown on the answering
  device, because possession of the phrase is the authorization. Restore needs
  at least one other device online; there is no cloud copy.
- **Removing a device ("Stop syncing")** marks it removed in the Personal space,
  removes its writer from the account's other spaces, blocks its network key and
  drops its connections (`deviceRemove`). The result reports
  `stillHoldsKey: true, keyRotated: false`. See section 8 and Known gaps G3.
- **Remote erase** (Stop syncing with erase, the default in the apps) records a
  `device.erase.<writer>` setting in the Personal space. When the removed device
  connects, an account device sends it, on a connection with no replication, one
  notice signed by the account identity and bound to that connection's handshake
  hash; the removed device erases itself if the notice names its own writer. This is
  best effort: a device that never reconnects, or runs modified code, keeps its data.
- **Log out of this device** writes the device's own removal, waits up to 30 s for
  another account device to receive it, then deletes the engine's storage directory.
- Every shared space's key is recorded in the account's **Personal space** as a
  `keys.put` event so the account's devices can open it. Whoever holds the
  Personal space key therefore holds every space key.

## 6. Pairing, invites and joining

The apps bring a device or person in only through an **8-digit code and admin
approval**, whether the code is typed or scanned from a QR. Codes are
**single-use and expiring**, and no key or seed is sent over the public network
in the clear. Raw invites remain in the engine for tests and tooling only.

| Method                                                         | Secret                | Lifetime and limits                                                          | Approval                                                     |
| -------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------ |
| **8-digit code** (link a device, or add a person)              | 8 digits              | 10 minutes; one use; at most 3 failed key exchanges per peer and 30 per code | The inviting device must tap Allow                           |
| **Invite text** (`peernotes1:`, engine tests and tooling only) | Blind-pairing invite  | 24 hours; first claiming device wins                                         | None for an ordinary space invite; not accepted by the apps  |
| **QR code** (`peernotes://link?c=<8 digits>`)                  | The same 8-digit code | 10 minutes; one use; same failed-exchange limit                              | The inviting device must tap Allow, just as for a typed code |

Source: `packages/core/lib/constants.js`, `core.js`, `link.js`, `pake.js`.

### Code pairing

- The joiner finds the inviter on a DHT topic derived from only the **first 3
  digits** of the code (`link.js`, `codeTopic`). An observer of the DHT learns
  3 digits, leaving 10^5 candidate codes.
- The two devices then run a **CPace-style password-authenticated key exchange**
  on ed25519 with libsodium (`packages/core/lib/pake.js`), bound to the
  connection's handshake hash and to the full code. A peer that does not know
  the code can test one guess per connection and learns nothing it can attack
  offline. A failed exchange counts against the link's budget of 30; the link
  then ends.
- Nothing but the exchange is accepted before key confirmation, and an invite is
  sent only to a confirmed channel after the inviter approves (`_sendInvite`).
  A link never sends the account seed; a linked device gets its own device key
  and a certificate from the account. If the channel closes before the invitation
  is sent, the pending request is dropped and the code keeps its original expiry
  and failed-exchange limits.
- The protocol is hand-assembled from libsodium primitives and has unit tests
  (`packages/core/test/pake.test.js`), but it has **not had an independent
  cryptographic review**.
- A QR uses the same code flow as a typed code.

### Invites and joining

- An admin creates a code bound to a role (admin, editor or viewer). Internally,
  it is backed by a blind-pairing invite (`BlindPairing.createInvite`). Both
  `link.create` and `account.link.create` return only
  `{ linkId, code, expires, role }`, with no `qr` or `invite`. The invite is sent only inside the confirmed
  code channel after approval. The inviting device stores only its public key
  and status, in `invites/<localId>.json`.
- On a pairing request the admin device checks that the invite exists, is not
  revoked, has not expired and, if already claimed, was claimed by the same
  writer (`_onPairRequestInner`). The first device to claim an invite owns it.
- An ordinary invite can never attach a device to an existing active person;
  only an account-link invite can add a device to the account's person
  (`shouldRejectExistingPerson`). Account pairing requires a matching person id
  and a seed-signed Ed25519 proof over
  `"peernotes/account-pair/v1" || inviteId || writerKey`.
  A claimed person id alone cannot add a device; a missing or invalid
  proof leaves the invite unclaimed.
- **Raw invite text remains a bearer secret in engine tooling.** An ordinary
  space invite made with `invites.create` can authorize a join without further
  approval within its 24-hour lifetime. The apps neither expose nor accept it.
  Every app QR carries only the code and requires admin approval.
- **The Personal space cannot be shared.** `invites.create` and `link.create`
  refuse it with `PERSONAL_SPACE`; `account.link.create` still allows approved
  account device linking. Sharing is per shared space, including every folder
  in it; there is no folder sharing.
- `peernotes://link?c=<8 digits>` is the only link the apps accept; it uses the
  code flow: account linking from the first-run/add-this-device
  context, or space joining from Join a space/the in-app scanner.

## 7. Authorization of events

All writes are events appended to a space's Autobase. Every replicated event is
validated and authorized again by every device when it is **applied**
(`packages/core/lib/apply.js`, `schema.js`), not only by the author:

- **Schema.** Known event type, exact field set, bounded sizes, and `writer`
  must equal the appending core's key. Events whose schema version is newer than
  the device supports interrupt the replica and the device asks for an update
  rather than misapplying them.
- **Membership and role.** The author's writer key must belong to an active
  device of an active member. Viewers cannot create or change content. Admin
  only: renaming a space, adding or updating members, adding other people's
  devices, publishing keys and settings. Members may remove themselves.
- **Owner rules.** The owner cannot be demoted
  or removed by others, only the owner manages other admins, and the last
  active admin cannot be removed or demoted. Only the owner can delete a space.
  These member rules are one pure function (`packages/core/lib/member-rules.js`)
  used both by the RPCs, which refuse before writing (`NOT_ADMIN`,
  `OWNER_PROTECTED`, `OWNER_ONLY`, `LAST_ADMIN`, `ALREADY_MEMBER`, `DEVICE_CAP`),
  and by apply, so the two cannot disagree.
- **Device cap.** A person can have at most 10 active devices in a space;
  apply rejects an 11th `device.add`.
- **Personal-only events** (settings, keys, themes, snippets, device requests)
  are rejected in shared spaces.
- **Writers.** A device becomes a writer only through a `device.add` event from
  an authorized member; viewers' devices are never indexers; indexers are
  capped at five; removing a member or device removes its writer. Demoting a
  member to viewer removes their devices' indexer status, after promoting an
  admin's device where one is available, and never leaves a space without an
  indexer (if no other device can take over, the last indexer stays).
- **Rejected events** are not applied. They are recorded with a reason and
  counted in the space's `invalidCount`, and later events still apply.
  Duplicates (same event id) are ignored.
- **Resource limits.** An event over 4 MiB is rejected, and fields have their
  own caps (for example 256 KiB for one compressed note edit; see
  `packages/core/lib/constants.js`). Decompression of note edits and versions
  is capped (`packages/core/lib/inflate.js`: 8 MiB per edit, 32 MiB per
  version, 128 MiB per note load), so a malicious edit cannot expand without
  bound; an over-cap note fails with `NOTE_TOO_LARGE` instead of crashing.
- **Timestamps** are writer-supplied. The schema requires a positive safe
  integer no larger than the maximum JavaScript date (`schema.js`).
  Last-writer-wins compares an ordering time, the writer key and the event id.
  The ordering time is the event's timestamp, capped at 5 minutes after the
  latest ordering time applied from any other person in the space
  (`packages/core/lib/stamp.js`, `FUTURE_SKEW_MS`). A far-future timestamp
  therefore cannot win conflicts permanently. Display times keep the event's
  own timestamp.

The Yjs note bodies are merged on read from all update records, so a
misbehaving editor can add content but cannot rewrite another member's events.

## 8. What a self-hosted server can and cannot read

The server is `packages/server`, running the same engine headless.

- **It can read everything.** Linking gives it the account seed and, through the
  Personal space, every space key. It relays sync, downloads every attachment
  (up to a configurable size cap, 100 MB by default), and serves the MCP
  endpoint. It is "a trusted device that can read your notes", exactly as the
  [server guide](../self-hosting/server.md) says.
- **It is not a blind relay.** The engine has no blind-peering support. The
  server cannot be configured to store notes it cannot read.
- **It cannot be enrolled from the phrase.** Linking needs a code from a desktop
  you approve; the phrase is never typed on the server.
- **Its disk.** The identity is sealed with `secret.key` (or
  `PEERNOTES_SECRET_KEY`); the space keys in `core/secrets/` are not
  (Known gaps G1). Anyone who can read the data directory can
  read your notes.
- **Server compromise is account compromise.** Removing a device does not
  rotate keys (Known gaps G3).
- **Network surface.** The server makes only outbound connections for sync and
  needs no inbound port. The one inbound surface is the MCP HTTP endpoint,
  loopback by default (section 10).

## 9. Metadata visible to the network

The content of notes is not visible to network observers. The following is:

- **Your IP address** to the peers you connect to and to the DHT nodes you
  announce to or look up through. PeerNotes does not route through Tor or a
  proxy. A VPN is outside its scope.
- **DHT topics.** Each space is announced under its Autobase **discovery key**,
  and your account under a keyed hash of the seed. These are hashes, not the
  keys, but they are stable identifiers: an observer can tell that the same
  topic is announced from different IPs over time. Joining peers learn which
  topics you serve only for topics they also know.
- **Code-pairing topic.** The first 3 digits of an active code (section 6).
- **Connection timing and volume**: when you are online, and roughly how much
  you sync.
- **Device public keys** (the swarm key) are visible to peers you connect to.
  Devices also record this key in each shared space's device record (`net` in
  `device.add`), which is what lets members' devices be shown with their
  version; they already see the key when connecting.
- **Presence (live cursors)** travel as sealed frames keyed from the space key
  (`presence.js`), so only members can read or forge them; their existence and
  size are visible to peers on the connection.
- **Live note edits** also travel as sealed frames keyed from the space key
  (`live.js`). Key holders can read them; origin signatures and receiver-side
  role checks restrict accepted edits (section 4). Their existence and size are
  visible to peers on the connection.
- The **public DHT bootstrap** nodes are the Hyperswarm defaults unless a
  bootstrap list is passed in (`bootstrap` option of `SpacesCore`).

## 10. The MCP endpoint (AI access)

See `packages/core/lib/ai-access.js`, `packages/mcp/src/http.ts`,
`apps/desktop/main/mcp-clients.js` and `packages/server/src/runtime.ts`.

- **Off by default** on desktop. The stdio helper talks only to the loopback
  HTTP endpoint. The desktop host rejects unexpected Host headers and any
  Origin header. It does not accept browser requests.
- **Authentication.** Every MCP request needs a nonempty bearer token.
  Desktop creates one random 32-byte key per connection and compares equal-length
  values in constant time. Keys are stored with the OS keystore or kept only
  in memory if unavailable. The main process copies a key on request and
  clears an unchanged clipboard after 60 seconds. The assistant configuration,
  clipboard managers and local processes may retain it. The client label
  identifies the credential used, not the process holding it.
- **Authorization.** Connections start empty. A folder inherits its closest
  ordinary rule, then the space default. The current space role limits writes.
  Private notes and descendants of private folders are excluded before search,
  previews and direct reads. Private marks are individual settings in the
  account's Personal space, keyed by space, item type and stable ID. Missing
  policy storage, invalid marks and unresolved ancestry deny access.
  Marks also gate AI writing on desktop and Android. They do not change a
  collaborator's rights, cover copies in other notes or retract earlier
  disclosures. Other devices and the server require updated code and a sync.
- **Desktop writes.** A prompt shows the target and proposed change. Approval
  is single-use. Denial, dismissal, disconnect or 45 seconds without an answer
  cancels the request. The core checks the grant, privacy, role and target
  again at commit time. The old shared desktop token and blanket approvals
  are ignored. The self-hosted server has independent whole-space grants and
  no interactive approval step.
- **Limits.** Request bodies over 4 MB are refused; requests time out after 60
  seconds; calls are rate-limited (120 per minute by default for the HTTP host).
  The activity log records tool name, space, outcome and duration, not note text
  or arguments.
- **Tool surface.** The core adapter exposes [nine standard note tools](../user/mcp.md#available-tools).
  It omits settings, links, versions, attachments and destructive operations.
  It masks internal link references. Secrets typed into an allowed note can
  still be disclosed to the assistant and its provider.
- **Handwriting.** Text tools suppress ink logs. Each desktop connection
  needs its own explicit opt-in to request an image. Each
  request checks current grants, privacy and page limits. The MCP host
  renders visible saved ink locally and returns one PNG and numeric page
  metadata. The provider may retain images. Disable access to block future
  requests. Restrict independent tools, filesystem and backup access outside
  PeerNotes. The MCP permission boundary covers only calls through PeerNotes.
- **Server mode.** On a server the endpoint can be bound beyond loopback, with
  `PEERNOTES_MCP_ALLOWED_HOSTS` required; the documented deployment puts a
  TLS-terminating proxy (Caddy) in front. The token is then the only
  credential protecting a notes endpoint reachable from the internet, and no
  limit on failed-token attempts was found (Known gaps G4).
- **Local processes.** Any process running as the same OS user can read the
  desktop's keystore-protected token or connect to the port if it knows the
  token. Disconnect a compromised desktop credential and reconnect it with
  a fresh key. Rotate a server key using `peernotes-server token rotate`.
- **A prompt-injection risk is inherent** to giving an AI assistant read and
  write access: text inside a note can try to instruct the assistant. Grant
  read-only access where possible and review the target and text of each
  proposed change.

### ChatGPT plan usage inside PeerNotes

The desktop and Android writing tools use [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source/sign-in).
The system browser returns to a temporary loopback listener. A one-time
state and PKCE bind the callback to the attempt. The app checks the signed
ID token, issuer, audience, expiry, nonce and plan permission. Device storage
protects credentials separately from MCP keys. AI access credentials cannot
authorize a ChatGPT request or expose saved ChatGPT sessions.

The client sends eligible requests directly to OpenAI and requests
`store: false`. The provider handles the submitted content under its policies.
An image-capable model receives a page image only after confirmation and
a privacy check. Sensitive text visible in that image is still shared.
Treat responses as suggestions and verify them before use. Private marks
cannot recall earlier requests.

## 11. Known limitations and non-goals

- **No key rotation and no true revocation.** Removing a member or device stops
  accepting their future events and drops their connections; it cannot take back
  data they already hold, and they keep the keys (section 8, Known gaps G3).
  A removed person's own devices drop the space when they learn of the removal,
  and the invites they used are revoked; a removed account device restored from
  the phrase on a fresh install is accepted again, because it holds the seed.
- **No forward secrecy for stored data.** A space key decrypts the space's whole
  history.
- **Compromised endpoint.** Malware, or anyone with your unlocked device or its
  app data, can read your notes.
- **Phrase hygiene.** A phrase written down insecurely defeats the account.
- **Metadata** is not hidden (section 9).
- **Denial of service by a space member**, by a peer in the code-pairing bucket
  (one peer gets 3 failed attempts, a code 30 in total, after which the code must
  be replaced), or by a crowded DHT is out of scope for
  the current design.
- **Both-ends trust in roles.** Roles are enforced by every honest device at
  apply time. They are not a cryptographic access control: every member,
  including a viewer, holds the key and can read the entire space.
- **Third-party code.** The Holepunch stack, Electron, React Native and other
  dependencies are trusted as shipped; see `THIRD_PARTY_LICENSES.md`.
- **No independent audit** of the protocol or the code has been done.

## 12. Known gaps

Findings from writing this document. They are weaknesses relative to what the
rest of the documentation might lead a reader to expect. They are recorded
here for tracking; a finding is removed when a change fixes it.

| ID     | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Evidence                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| **G1** | **Per-space encryption keys are plain JSON files** on every platform (the OS keystore protects only `identity.json`, and only on the desktop and server). Anyone who can read the data directory can read all notes without the account seed or `secret.key`. The server guide already notes this. The local journal also holds unsynced edits in plaintext on disk, with the same data-directory exposure.                                                                                                                                                              | `packages/core/lib/registry.js` (`saveSecret`), `packages/core/lib/fsx.js`, `packages/core/lib/journal.js` |
| **G2** | **On Android the account seed is a plain file** (no Android Keystore codec is passed to the engine). Protection is the app sandbox and the device lock only.                                                                                                                                                                                                                                                                                                                                                                                                             | `apps/mobile/backend/worklet.js`, `docs/developers/accounts.md`                                            |
| **G3** | **Removal does not revoke read access.** A removed member or device keeps the space key (or the account seed) and any data it can still obtain. The engine blocks the removed device's network key and its writer, but a removed party that knows a space's discovery key can in principle still connect to a device that serves it; whether such a peer is served the encrypted blocks was **not verified**. The remedy is to create a new space and migrate.                                                                                                           | `packages/core/lib/account-manager.js` (`deviceRemove`), `docs/developers/accounts.md`                     |
| **G4** | **No lockout or limit on failed MCP token attempts**, and the general rate limit counts tool calls, not authentication failures. This matters only for a server MCP endpoint exposed to the internet; use a long random token (the default) and keep the endpoint behind your proxy, or leave it on loopback and tunnel.                                                                                                                                                                                                                                                 | `packages/mcp/src/http.ts`                                                                                 |
| **G5** | **The code-pairing protocol is custom** (CPace-style on ed25519 from libsodium primitives) and has no independent review.                                                                                                                                                                                                                                                                                                                                                                                                                                                | `packages/core/lib/pake.js`                                                                                |
| **G6** | **Release key compromise lets an attacker sign a malicious update for every device.** The private key exists only as the CI secret `RELEASE_SIGNING_KEY` and every release needs a maintainer's tag, but whoever obtains the secret can publish feeds and manifests that all updaters trust; on Android the OS still requires the matching APK signing key. Mitigated by keeping the key only as a CI secret and by key rotation (add the new public key one release, sign with it the next, remove the old after that), as described in `docs/developers/releasing.md`. | `scripts/release-key.mjs`, `packages/core/lib/release-keys.js`, `.github/workflows/release.yml`            |

## 13. Assumptions

The model holds only if these are true:

1. The OS, the Electron runtime and the Bare runtime are not compromised, and
   the OS keystore does what it claims.
2. libsodium (`sodium-native`), `hypercore-crypto`, HyperDHT's Noise
   implementation, Autobase and Hypercore encryption are correct. They were not
   audited here.
3. The device's disk is encrypted if the device can be stolen (see G1 and G2).
4. The recovery phrase is kept private. 8-digit codes and their QR forms are
   shared only with the intended person, over a channel you trust, within their
   lifetime, and admins approve only the intended device or person.
5. People you add to a space are trusted not to leak what they can read.
6. A self-hosted server is run on hardware you control and is kept updated and
   behind a firewall.
7. The Git backup host is private, and, if you chose readable mode, trusted with
   your plain Markdown. Encrypted backup mode uses libsodium
   `crypto_secretstream_xchacha20poly1305` with a random 32-byte key
   (`packages/core/lib/backup/crypto.js`); note and folder names are visible
   unless you choose to hide them.
8. System clocks are roughly correct (conflict resolution uses writer
   timestamps).

## 14. Not verified

Collected so reviewers know where to look first:

- Cipher, nonce handling and authentication of Autobase / Hypercore block
  encryption (upstream).
- Noise handshake pattern and DHT behaviour (upstream).
- Whether a peer that knows a removed space's discovery key can still fetch
  encrypted blocks (G3).
- The full contents of the MCP tool list with respect to secrets.
- Whether recovery kits or exports (`packages/core/lib/import-export.js`)
  contain key material beyond what their documentation states.
- Behaviour of the Android foreground service and notifications as a data
  exposure.

## 15. Reviewing and updating this document

Change this file in the same pull request as any change to pairing, key
storage, event authorization, the MCP endpoint, or the server's trust model.
Report a security problem privately, as described in [SECURITY.md](../../SECURITY.md).
