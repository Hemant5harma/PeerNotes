# Accounts: one identity, a 24-word recovery phrase

Status: implemented in `packages/core`. Code: `lib/account.js` (pure helpers),
`lib/account-manager.js` (state, RPCs, account channel), link/restore hooks in `lib/core.js`.

## How it works

**The seed is the identity.** A person is one Ed25519 key pair derived from a 32-byte
seed (`crypto.keyPair(seed)`). The recovery phrase is that seed encoded as 24 BIP39
English words (256 bits plus 8 checksum bits, `@scure/bip39` 1.6.0). Encoding is lossless:
the same 24 words always give the same person id (the public key).

**Person vs device.** The person id (public key) is shared by every device of the
account, and is what spaces and Members show. Everything device-unique is generated on
the device and never shared: the Autobase writer key of each space, and the Hyperswarm
(network) key. A device is one writer key in the account's Personal space, tagged with
the person id, a label, a platform and its network key.

**Storage.** The seed lives only in `secrets/identity.json` (written with the existing
`writeJsonAtomic(..., { secret: true })`, same as before). `account.json` holds only
non-secret state (flags, device name, restore progress). The phrase is derived on demand
when `account.showPhrase` / `account.createPhrase` is called with `confirm: true`; it is
never stored, never put in events, logs or `account.json`, and the temporary seed copies
are zeroed. The secret key is never copied into the Personal view.

**OS keystore (desktop).** The engine takes an optional `secretsCodec`
(`{ encrypt, decrypt, isAvailable }`). The desktop app passes one built on Electron
`safeStorage` (Windows DPAPI; Keychain / libsecret elsewhere), so `identity.json` is stored as
`{ "v": 2, "enc": "os", "publicKey": hex, "data": base64 }`, where `data` is the 64-byte
secret key encrypted by the OS. An existing plain (v1) file is re-written encrypted on first
launch (temp file, fsync, rename; no plain copy is kept). If the keystore later becomes
unavailable or decryption fails, the engine raises `KEYSTORE_UNAVAILABLE` and leaves the file
untouched; it never generates a replacement identity. Without a codec (Android) the file is
plain v1, as before.

**Two different things.** _Your account & devices_ (Settings) adds your **own**
devices to your account: they get your recovery seed and every space you have, including
the Personal space. _Share & members_ (per shared space) gives **another person** access
to one space with a role. The Personal space can never be shared (`PERSONAL_SPACE`), and
an account code used in the space-join screen (or the other way round) is refused with
`WRONG_CODE_TYPE` before any approval prompt appears.

**Names.** The display name is stored once, as the `account.displayName` setting in the
Personal space; every device reads the same value and propagates it to shared spaces with
a name-only `member.update`. A device name lives in the device record's `label`; a rename
on one device wins over the cached name on others.

**Linking a device (code or QR).** `account.link.create` makes a normal pairing link
flagged `account` and returns only `{ linkId, code, expires, role }`, with no `qr` or
`invite`, just like `link.create`. The 8-digit code is single-use and expires after
10 minutes. Every QR encodes only `peernotes://link?c=<8 digits>` and runs the same
code flow, with admin approval every time. The new device calls `account.link.join`
(only on a fresh device). The seed is sent in the pairing `invite` message, which
travels only inside the already
end-to-end encrypted pairing channel, and only after the existing device owner approves.
The new device adopts the seed as its identity, drops its empty throwaway Personal space,
joins the account's Personal space as a new writer, and the account's shared spaces follow
(keys are kept in the Personal space; other devices add the new writer to each space).

Before adding the writer, the inviting device verifies a seed-signed Ed25519 proof
over `"peernotes/account-pair/v1" || inviteId(32) || writerKey(32)`. Account pairing
user data is `personId(32) || writerKey(32) || sig(64)` (128 bytes). A claimed person
id alone, or a proof for another invite or writer, is refused without claiming the
invite. Ordinary space pairing still uses 64-byte user data.

_Code pairing is authenticated by the code._ Before any hello, approval or seed, both
devices run a password-authenticated key exchange (CPace, `lib/pake.js`) with the full
8-digit code, bound to the encrypted connection, and confirm it with a MAC. A peer that does
not know the code cannot raise an approval request, and the joining device ignores any
invite (and account seed) from a peer that has not proved the code. The swarm topic is
derived from only the first 3 digits, so it does not reveal the code. Each link allows 30
failed attempts in total, 3 per peer. Code pairing uses protocol `peernotes/code/2`. The apps accept only
`peernotes://link?c=<8 digits>` links and QR codes; anything else is not a PeerNotes code.

**Account topic and restore.** Devices of an account join a Hyperswarm topic equal to a
keyed hash of the seed (`peernotes/account/topic/v1`); the seed itself is never a topic.
On each connection a Protomux channel exchanges fresh nonces and each side signs a proof
bound to that connection (handshake hash, the peer's nonce, role) with the identity key.
Only a peer that holds the seed passes. `account.restore` (fresh install only): derive the
identity from the phrase, join the topic and announce "restoring". An online device of
the account then adds the restoring device's writer to the Personal space and sends the
Personal space key; shared spaces follow through the published keys. If no device is
online the restore waits (state `waiting-for-devices`) and retries until one appears; the
app does not create a new Personal space meanwhile. With a self-hosted always-on server
linked ([docs/self-hosting/server.md](../self-hosting/server.md)), there is an online device at all times, so a restore
completes even when every personal device is off. `account.restore.cancel` returns to a
fresh random identity.

Restore states (`account.status().account.state`): `waiting-for-devices` (no device of the
account online yet), `restoring` (a device answered; the app shows "Downloading your
notes…" and no "Start fresh"), `interrupted` (the app stopped between adopting the seed
and finishing; the user enters the phrase again) and `ready`. Cancelling a restore that
already became an active device writes `device.remove` for that device first.

A failed account join removes every space it created and restores the old identity.

## RPCs

`account.status`, `account.createPhrase {confirm}`, `account.showPhrase {confirm}`,
`account.verifyPhrase {words}`, `account.restore {words, deviceName?}`,
`account.restore.cancel`, `account.devices`, `account.stopSyncing {deviceId}`,
`account.device.rename`, `account.profile.set`, `account.link.create`,
`account.link.join {code, deviceName?}`. There is deliberately no RPC
that reveals the phrase without `confirm` or marks it saved without `verifyPhrase`. `confirm` must be the
boolean `true`. Errors: `INVALID_PHRASE` (details: reason, 0-based `wordIndex`, suspects),
`NOT_FRESH`, `NOT_ACCOUNT_LINK`, `WRONG_CODE_TYPE`, `DEVICE_CAP`, `BUSY`, `NOT_FOUND`,
`NOT_WRITABLE`, `INVALID_INPUT`.
Event: `account.changed`.

## Stop syncing (device removal)

`account.stopSyncing` marks the device removed in the Personal space, removes its writer
from the account's shared spaces, adds its network key to a local block list, and drops
live connections from it. Other devices see the removal through the Personal space log and
block it too. **There is no key rotation.** What this guarantees: the account's
devices stop accepting its edits and stop replicating new data to it, as long as it
connects with the key it announced. What it does not guarantee: the removed device still
has the account seed, so it can derive the identity, and it keeps every note it already
downloaded. Because the Personal space keeps a request record for every space each device
holds, removal reaches spaces that device created itself, not only ones it received.
Someone who copied the phrase or the seed can re-create the identity on a
new device. If a device is lost or stolen and notes are sensitive, treat the account as
exposed; real revocation (new identity, re-keyed spaces) is future work.
A removed device that is later restored from the phrase and announces the same network key
is accepted again; "Remove" is not revocation and the app says so. Known limit: restoring
on the _same install_ that was removed is still refused at connection time; restore on a
fresh install instead.

## Sharing a space with other people

Roles: **Owner** (everything; cannot be removed or demoted), **Admin** (invite people,
change roles, remove people), **Editor** (edit notes and folders), **Viewer** (read only).
Rules live in one pure function, `lib/member-rules.js` `checkMemberOp`, used both by the
RPCs (to refuse before writing) and by `apply` (to decide deterministically). Refusals:
`NOT_ADMIN`, `OWNER_PROTECTED`, `OWNER_ONLY`, `LAST_ADMIN`, `ALREADY_MEMBER`, `DEVICE_CAP`.

- Joining is by 8-digit code only, and an admin approves every request. The approval prompt
  shows the person, their device, the space and the role.
- Only an admin with an active device can approve; a device demoted below admin closes its
  pairing listener. Three failed code attempts from one peer (30 per code) end that peer's
  attempts; revoking an invite ends its live code.
- Removing a person revokes the invites they used; their devices drop the space locally.
- Only the owner can delete a space; everyone else can leave it.
- A person can have at most 10 active devices in one space. A viewer's devices are never
  indexers; demoting someone to viewer hands their indexer slots to an admin's device and
  never leaves the space without an indexer.

## Server devices (always-on peer)

An always-on server can join the account as a device of kind `server`,
labelled "Always-on server", running headless from your own hardware via the
`peernotes-server` CLI — see [docs/self-hosting/server.md](../self-hosting/server.md) for setup.

- **Enrolment is code + approval, the same flow as any device.** The desktop
  shows an 8-digit code (**Settings → Your account & devices → Add a device**), the
  server runs `peernotes-server link 1234 5678`, and you approve on the
  desktop. **The recovery phrase is never typed on the server** — and because
  `link` requires a fresh data directory (like any link or restore), a server
  cannot be enrolled from the phrase at all.
- **It is a full, admin-capable account device and counts toward the
  5-indexer cap** like any other device. It holds the seed and every space
  key (that is what lets it relay sync and serve AI requests), so it is a
  trusted device — protect the machine like a laptop.
- **Removing it is "Stop syncing with this device"** in the device list, with
  exactly the same limits as above: no key rotation — the server keeps the
  seed and the notes it already downloaded.

## Threat model

Protects against: a network observer or other peers (all traffic is encrypted, topics are
derived hashes, the seed never travels outside the encrypted pairing channel or the
mutually authenticated account channel); someone who finds the account topic but lacks
the seed (fails the proof); replay of a proof on another connection (bound to handshake
hash and nonces); the phrase leaking via logs, events, backups or `account.json`.

Does not protect against: malware or someone with access to the unlocked device (the seed
is protected by the OS keystore on desktop; on Android it is on disk in
`secrets/identity.json`, protected only by file permissions, not the Android Keystore.
This is a known limit); a phrase written down insecurely; a removed or stolen device (see
above); a user approving a link code for the wrong device.

## Limits

- No key rotation or true revocation on device removal.
- Seed stored in the app's secrets file, not the Android Keystore / Windows DPAPI.
- Restore needs at least one other device of the account online (there is no cloud
  copy) — a self-hosted always-on server ([docs/self-hosting/server.md](../self-hosting/server.md)) satisfies this.
  Without one, the phrase alone cannot recover notes.
- Link and restore only onto a fresh device (no merging of two populated accounts).
- Passkeys and display-name/avatar sync beyond the simple display name are not included.
