# Releasing PeerNotes

The pipeline is
`.github/workflows/release.yml`; the trust root is the release key
(`packages/core/lib/release-keys.js`). This page is for maintainers with push
rights — nothing here is needed to build or contribute.

## What to release

Release only the app you changed. The tag picks what is built:

| Tag              | Builds and updates                  | Version to raise                                               |
| ---------------- | ----------------------------------- | -------------------------------------------------------------- |
| `desktop-vX.Y.Z` | Windows, macOS and Linux            | `apps/desktop/package.json`                                    |
| `mobile-vX.Y.Z`  | Android                             | `apps/mobile/package.json`, `apps/mobile/app.json`             |
| `server-vX.Y.Z`  | The self-hosted server              | `packages/server/package.json`                                 |
| `vX.Y.Z`         | Everything, all at the same version | The root `package.json` and every workspace, and all the above |

Add `-beta.N` for a beta release, for example `mobile-v0.3.1-beta.1`.

The MCP server has no release of its own: it is compiled into the desktop app
and the server. To ship an MCP change, release those two. The same goes for the
other shared packages: release each app that needs the change.

**Use a `vX.Y.Z` release when:**

- the data schema (`SCHEMA_VERSION`) changes. Devices on an older schema stop
  syncing, so every app must get it together. The workflow refuses a single-app
  release in this case;
- it is the first release after 0.2.0. Apps up to 0.2.0 read only the shared
  feed, so one joint release must move them to the per-app feeds. The workflow
  refuses single-app releases until this is done.

A joint version must be higher than every app's current version.

### Releasing one app

1. Raise the version, for example
   `npm version 0.3.1 -w peernotes-desktop --no-git-tag-version`
   (`peernotes-mobile` or `@peernotes/server` for the others). Then:
   - desktop: set the default `VERSION` in `scripts/install.sh`;
   - mobile: set `expo.version` in `apps/mobile/app.json` and raise
     `expo.android.versionCode` by one;
   - server: set the default `VERSION` in `scripts/install-server.sh`.
2. Update [CHANGELOG.md](../../CHANGELOG.md), with the app in the heading, for
   example `## [Desktop 0.3.1] - 2027-01-15`.
3. Run `npm run check-versions` and `npm test`, and merge to `main`.
4. Tag and push: `git tag desktop-v0.3.1 && git push origin desktop-v0.3.1`.

The tag must equal the app's version exactly; the workflow fails before building
anything if they differ. Push one tag at a time and wait for its run: GitHub
keeps only one waiting run and cancels any older waiting one.

## What the release workflow does

`.github/workflows/release.yml` runs on the tags above:

1. **Check.** Verify the tag matches the app version, then run
   `npm test`. Any failure stops the release with nothing published.
2. **Build** (only the jobs the tag needs, in parallel): the Windows installer with its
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
feeds are updated last, so a half-finished release is never advertised. Mobile
and server releases are never marked "latest" on GitHub, because the desktop
install scripts download from the latest release. Runs
are serialized, so two tags cannot overwrite each other's feeds.

## The `feed` release and the channel feeds

Each channel is advertised by a **feed**: a signed manifest uploaded to a
permanent GitHub release tagged `feed`:

- `<app>-stable.json` + `.sig` — the app's newest stable release only;
- `<app>-beta.json` + `.sig` — the app's newest release, beta or stable,
  whichever is newer. A stable release therefore updates both feeds.

`<app>` is `desktop`, `mobile` or `server`. A `vX.Y.Z` release updates the feeds
of all three, plus `stable.json` and `beta.json`, which apps up to 0.2.0 read.
Each signed feed names its app, and an app refuses another app's feed.

Devices fetch
`https://github.com/Hemant5harma/PeerNotes/releases/download/feed/<app>-<channel>.json`.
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
- [ ] Set every version: the root `package.json` and every workspace carry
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
