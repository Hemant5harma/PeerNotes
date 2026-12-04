# Changelog

All notable changes to PeerNotes are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - 2026-12-04

### Security

- Linking a device by code: a peer that received this device's confirmation and then
  disconnected without answering no longer escapes the attempt limit, so a code can
  no longer be guessed by trying it and hanging up.
- Restore from backup: the saved GitHub token is only sent to https://github.com
  repositories, and a token typed for a restore no longer replaces the token that
  scheduled backups use.
- A shared note with one very long line, or a long run of spaces, no longer freezes
  the desktop note list or the note info panel on desktop and Android.

### Fixed

- Server installer: the default install no longer leaves the server bundle in `/`, and
  `--mcp-domain` sets up a Caddy proxy that AI tools can actually reach (before, every
  MCP request through it was rejected with 403).
- Android: the APK carries version code 2; 0.1.0 shipped with Expo's default of 1.

## [0.1.0] - 2026-12-04

First public release. PeerNotes is a local-first, peer-to-peer Markdown notes app for
the desktop (Windows, Linux, macOS) and Android, with an optional always-on server
you run yourself. There is no PeerNotes cloud and no PeerNotes account.

### Notes

- Markdown editor with Live, Source and Reading modes, formatting helpers, slash
  commands, wiki links, images and spell check, on desktop and Android.
- Tables edited in place in Live mode: move between cells with Tab and Enter, add,
  move and delete rows and columns, align and resize columns, and switch a table to
  full width. Tables stay plain Markdown.
- Spaces with a folder tree, note lists with sorting and drag and drop, pinned and
  favourite notes, daily notes and backlinks.
- Version history for every note, note info and restore.
- Per-space full-text search with plain-text previews in note lists.
- Attachments stored per space and encrypted at rest, with a trash and a download
  policy.
- Markdown import and export.
- Opt-in Git backup to a private repository, encrypted or as readable Markdown, with
  scheduling and restore.

### Sync

- Every space is its own encrypted log that replicates directly between devices and
  converges to the same state on every device.
- Every device keeps a complete copy of each space it belongs to, so its notes stay
  readable when the other devices are offline or lost.
- Note bodies merge character by character; other fields use last-writer-wins with a
  bound on future timestamps.
- Live typing between open editors, with durable saves batched in the background.

### Accounts and sharing

- One identity per person from a 24-word recovery phrase, with recovery files.
- Link a new device with an 8-digit code, typed or scanned as a QR code, approved on
  a device you already have. Each device has its own key certified by the account.
- Shared spaces with owner, admin, editor and viewer roles. Every join is approved by
  an admin. The Personal space is never shared.
- Stop syncing with a device, optionally asking it to erase its local data.

### AI

- Optional local MCP server so AI assistants can read and edit notes with per-space
  permissions, approvals and an activity log. Off by default.

### Apps

- Desktop: tray, onboarding, tabs, three layout modes, a command palette, keyboard
  chords and a schema-driven Settings dialog.
- Android: background sync with a foreground service, home and launcher shortcuts,
  deep links and Share to PeerNotes.
- Thirteen theme families with light and dark modes, accents and reading comfort
  settings.

### Server

- Headless server peer that joins your account as an always-on device, with an
  optional MCP endpoint, installed with one command.

### Distribution

- One-line installers for the desktop and the server, with checksum verification.
- Signed update feeds for Windows, Linux, Android and the server, and checksum-verified
  downloads on every platform. On macOS, run the installer again to upgrade.
- Tagged release builds with a signed release manifest.
- Apache-2.0 licence, third-party notices and a dependency licence check.

### Fixed

- Git backup: "Back up now" clicked while an automatic backup is running now backs up
  again once that run ends, so it includes edits made after the running backup started.
  Before, it returned the running backup's result and those edits waited for the next
  automatic run.
- Linux packages: the pacman package no longer depends on http-parser, which Arch no
  longer ships, so it installs on Arch. The deb package now depends on libgbm1 and on
  the real ALSA library (libasound2t64 on Ubuntu 24.04), so the app starts on minimal
  Ubuntu 22.04 and 24.04 installs.
- Server: the server bundle is readable by the peernotes service user, so
  install-server.sh no longer fails at init with "Cannot find module".

### Security

- Updated dompurify to 3.5.1 (used by diagrams in the editor), cross-spawn to 7.1.2
  (used by the MCP server library) and node-forge to 1.4.4 (Android build tooling) for
  published security advisories.
