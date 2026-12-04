# Releasing PeerNotes

The pipeline is
`.github/workflows/release.yml`; the trust root is the release key
(`packages/core/lib/release-keys.js`). This page is for maintainers with push
rights — nothing here is needed to build or contribute.

## One version line, one tag

The repository carries a single version line: the root `package.json` and
every package and app under `packages/` and `apps/` share the same version.
`npm run check-versions` (`scripts/check-versions.js`) verifies it — run it
before tagging.

- Tag `vX.Y.Z` for a stable release.
- Tag `vX.Y.Z-beta.N` for a beta release.
- The tag must equal the version line exactly (`v` plus the version). The
  workflow compares the two and fails before building anything if they differ.

## What the release workflow does

`.github/workflows/release.yml` runs on a pushed `v*` tag:

1. **Check.** Verify the tag matches the repository version, then run
   `npm test`. Any failure stops the release with nothing published.
2. **Build** (five jobs in parallel): the Windows installer with its
   `latest.yml`; the Linux AppImage, deb and pacman packages with
   `latest-linux.yml`; the macOS zips for Apple Silicon and Intel
   (`PeerNotes-<version>-mac-arm64.zip` and `-mac-x64.zip`, unsigned, built
   on one macOS runner); the signed Android APK (keystore decoded from the
   secrets); the server tarball (`scripts/pack-server.mjs`) with the
   installer script. The macOS zips are not in the signed update manifest: the
   app on macOS points to the release page, and `scripts/install.sh` installs
   or upgrades it, checking `SHA256SUMS`.
3. **Publish.** Collect the artifacts, write the manifest with
   `scripts/release-manifest.mjs`, sign it with `RELEASE_SIGNING_KEY`, create
   the GitHub release — a pre-release when the tag contains `-beta.` — upload
   the artifacts and the electron-builder yml files, then update the feeds.

The release is created as a draft and goes public only complete, and the
feeds are updated last, so a half-finished release is never advertised. Runs
are serialized, so two tags cannot overwrite each other's feeds.

## The `feed` release and the channel feeds

Each channel is advertised by a **feed**: a signed manifest uploaded to a
permanent GitHub release tagged `feed`:

- `stable.json` + `stable.json.sig` — the newest stable release only;
- `beta.json` + `beta.json.sig` — the newest release, beta or stable,
  whichever is newer. A stable release therefore updates both feeds.

Devices fetch
`https://github.com/Hemant5harma/PeerNotes/releases/download/feed/<channel>.json`.
The first release run creates the `feed` release; every later run overwrites
the feed files (`gh release upload --clobber`) after the versioned release is
complete.

## Required GitHub secrets

| Secret                        | What it holds                                                                                                                       |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `RELEASE_SIGNING_KEY`         | The Ed25519 release private key (hex). Signs every manifest and feed                                                                |
| `ANDROID_KEYSTORE_B64`        | The Android release keystore (`.jks`), base64-encoded                                                                               |
| `ANDROID_KEYSTORE_PROPERTIES` | The matching `keystore.properties` content: passwords and alias. `storeFile` is rewritten in CI, so your local path does not matter |
| `GITHUB_TOKEN`                | Granted `contents: write` on the publish job to create the release and upload the feeds                                             |

A missing secret fails the run: the workflow refuses to publish anything
unsigned, and it refuses an Android build without the release signing
configuration.

## The release key

Generate the key pair **offline**, on a machine you control:

```sh
node scripts/release-key.mjs
# PUBLIC (hex): …
# RELEASE_SIGNING_KEY (SECRET): …
```

- Put the **public** key in the list in `packages/core/lib/release-keys.js`.
  The apps and the server verify updates with every key in the list. The
  release job checks its own signature against this list and stops before
  publishing if the secret does not match.
- Store the **private** key only as the `RELEASE_SIGNING_KEY` secret. Never
  commit it, and never paste it into an issue, a log or a chat.
- Whoever holds it can sign an update that every device trusts
  ([threat model](../security/threat-model.md), Known gaps G10). The Android
  keystore is a separate key, enforced by Android itself.

## Key rotation

Rotation takes three releases, so every updating device learns
the new key before the old one is dropped:

1. **Release A** — add the new public key to `packages/core/lib/release-keys.js`
   (the list now holds two keys). Still sign with the old key.
2. **Release B** — replace the `RELEASE_SIGNING_KEY` secret with the new key
   and sign with it. Every device from release A on verifies it.
3. **Release C** — remove the old public key from the list. The old key is
   now revoked.

Devices still older than release A cannot verify release B or later; they stop
updating and need a manual install from the releases page.

## If the key leaks

1. Generate a new key pair offline (`node scripts/release-key.mjs`).
2. Publish one more release **signed with the old key** whose only change is
   adding the new public key to `packages/core/lib/release-keys.js`. Do this
   quickly — an attacker holding the leaked key can sign too. Every device
   that installs this release learns the new key.
3. Replace the `RELEASE_SIGNING_KEY` secret with the new key and remove the
   old public key in the release that follows: the old key is now revoked and
   useless.
4. Devices that missed the transition release cannot verify anything signed
   with the new key. They never update by themselves again — they need a
   manual install from the
   [releases page](https://github.com/Hemant5harma/PeerNotes/releases).

## First beta release checklist

- [ ] Generate the release key offline (`node scripts/release-key.mjs`), add
      the public key to `packages/core/lib/release-keys.js`, and add the
      private key as the `RELEASE_SIGNING_KEY` secret.
- [ ] Add the Android secrets: `ANDROID_KEYSTORE_B64` (the base64 keystore)
      and `ANDROID_KEYSTORE_PROPERTIES` (passwords and alias).
- [ ] Set the version line: the root `package.json` and every workspace carry
      the same version, and `npm run check-versions` passes. Also raise
      `expo.android.versionCode` in `apps/mobile/app.json` by one.
- [ ] Update [CHANGELOG.md](../../CHANGELOG.md): move the `[Unreleased]`
      entries under the new version.
- [ ] `npm test` passes at the repo root.
- [ ] Tag `vX.Y.Z-beta.1` (for example `v0.9.0-beta.1`) and push it.
- [ ] Watch the workflow: the release appears as a pre-release with every
      artifact, the manifest and its signature, and the `feed` release carries
      both feeds.
- [ ] Confirm a real update: a desktop, a phone and a server on the previous
      version all see the release and install it.
