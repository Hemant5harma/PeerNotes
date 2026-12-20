# Updates

PeerNotes keeps itself up to date. The apps check for new versions in the
background, download quietly, and ask you before installing. Nothing is
installed without being verified against a signature first.

The desktop app, the Android app and the server are released separately, so their
version numbers can differ. Different versions sync with each other; an app tells
you when it must be updated to keep syncing.

## On the desktop

The app checks at start and then every six hours. A new version downloads in
the background while you keep working. When the download is complete and
verified, a banner appears: **Update ready — Restart to update**.

- **Restart to update** saves your open notes, closes the sync engine
  cleanly, installs, and starts the new version. If a change cannot be saved,
  PeerNotes asks before it closes.
- **Later** hides the banner. The update installs by itself the next time you
  quit the app.
- **What's new** opens the release notes.

Windows and the Linux AppImage update in place. The **deb and pacman packages
install through your system's admin prompt**; cancel it, and the app keeps
the old version and offers the update again later.

## On Android

The app checks the same way and downloads the update **on Wi-Fi only, unless
you allow mobile data** in **Settings → Updates**. It then shows **Update
ready — Install** and hands the verified file to the Android installer. Android
always asks you to confirm; the first time, it also asks you to allow
PeerNotes to install apps.

Builds distributed through an app store turn the in-app updater off: they
update through the store like any other app.

## Stable and Beta channels

Every device picks its own channel in **Settings → Updates**. **Stable** is
the default. **Beta** gets new versions earlier, with less testing.

Leaving Beta never downgrades the app: after switching back to Stable you stay
on your version until Stable moves past it. The server has its own channel too
([server guide](../self-hosting/server.md)).

## What an update check sends, and turning it off

A check is a plain request to GitHub, where the releases are published. It
carries only the user agent `PeerNotes/<version>` — **no account, device or
note data**. GitHub sees your IP address and can tell you use PeerNotes. See
[Privacy](privacy.md).

To send nothing at all, turn automatic checks off in **Settings → Updates**.
The app then contacts no update server until you press **Check for updates**.

## Every update is verified before it installs

Each release publishes a manifest — the version, the channel, and the name,
size and SHA-256 of every file — signed with the PeerNotes release key. The
public key is built into the app. An update installs only if the signature and
the downloaded file's hash match; otherwise the file is deleted, nothing is
installed, and you see "The update could not be verified".

On Android the system adds its own check: it refuses an update that is not
signed with the same key as the installed app.

Each device remembers the newest verified version on each channel. A feed
that offers an older version on the same channel triggers a stale-feed
warning and blocks installation. Stable and Beta have independent histories,
so switching back to Stable uses the device's previous Stable checks.

On startup, Android removes cached APKs for the installed version and older
versions.

## When another device falls behind

Devices tell each other their app version when they connect, and the Devices
list shows each device's version.

- **"‹device› runs an older version and may stop syncing — update it"** —
  that device, one of yours or a member's in a shared space, runs a version
  that may not understand newer data. Update it soon; it keeps working until
  then.
- **"Update to keep syncing this space"** — another device has written data
  this version cannot read, and the space has stopped syncing. The button
  installs the update, and the space resumes by itself.

Shown versions are information only; they never change who can access a
space.
