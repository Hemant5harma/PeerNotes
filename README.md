<div align="center">
  <br />
  <img src="brand/peernotes-logo.png" alt="PeerNotes" width="128" height="128" />

# PeerNotes

### Private Markdown notes that sync directly between your own devices.

No cloud, no account. End-to-end encrypted, local-first and open source.

[![CI](https://github.com/Hemant5harma/PeerNotes/actions/workflows/ci.yml/badge.svg)](https://github.com/Hemant5harma/PeerNotes/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Hemant5harma/PeerNotes?label=release)](https://github.com/Hemant5harma/PeerNotes/releases/latest)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android-lightgrey)](#download)

[Download](#download) · [Documentation](docs/README.md) · [Discussions](https://github.com/Hemant5harma/PeerNotes/discussions) · [Security](SECURITY.md)

<!-- Demo: add a short GIF of typing on the desktop and the text appearing on a phone, for example
     <img src="brand/peernotes-demo.gif" alt="Typing on the desktop and the note updating on a phone" width="820" /> -->

</div>

> **Beta: keep backups.** Version 0.1.0 is the first public release. Formats and behaviour may still change, and a lost 24-word recovery phrase cannot be recovered by anyone. Read the [threat model](docs/security/threat-model.md) for what is and is not protected.

---

## Contents

- [About](#about)
- [Features](#features)
- [Download](#download)
- [Getting started](#getting-started)
- [How it works](#how-it-works)
- [AI access (MCP)](#ai-access-mcp)
- [Self-hosted server (optional)](#self-hosted-server-optional)
- [For developers](#for-developers)
- [How this project was built: mostly with AI](#how-this-project-was-built-mostly-with-ai)
- [Contributing](#contributing) · [Security](#security) · [License](#license)

## About

PeerNotes is a local-first, peer-to-peer, end-to-end-encrypted notes app for Windows, macOS, Linux and Android, with an optional self-hosted always-on peer and an MCP server for AI assistants.

Your notes live on your devices and travel directly between them. There is no PeerNotes cloud to sign up for, nothing to pay for, and nobody in the middle who can read what you write.

## Features

- **Markdown notes** with tables, task lists, wikilinks, tags, callouts, Mermaid diagrams, KaTeX math and code highlighting, edited live with CodeMirror in Live, Source or Reading mode.
- **Peer-to-peer sync** between your devices, with no PeerNotes cloud and no account. Concurrent edits to one note are merged character by character with Yjs, and a keystroke reaches another online device within about two seconds.
- **Spaces.** A Personal space for your own devices, which cannot be shared, and shared spaces for other people, with Admin, Editor and Viewer roles. People join and devices link with a single-use, 8-digit code (or its QR) that expires after 10 minutes, and an admin approves every join.
- **One identity, 24-word recovery phrase.** Restore your account on a new device from the phrase while at least one other device of yours is online.
- **Background sync.** The desktop app lives in the tray; Android uses a foreground service. Devices catch up automatically when they reconnect.
- **Version history** for every note, including versions made before an AI edit or a restore, and daily notes.
- **Attachments** (images and files) that sync between devices.
- **Full-text search** per space, 13 theme families, a command palette and keyboard shortcuts on desktop.
- **Import and export** as Markdown files, and an opt-in **Git backup** (encrypted or readable Markdown) to your own private repository.
- **AI access over MCP** (optional, off by default): a local, token-protected server with per-space permissions where every AI change is attributed and undoable.
- **Self-hosted server peer** (optional): an always-on device you run yourself, so sync does not need two devices online at once.

No analytics and no telemetry. Diagnostics stay local and exclude your content. See [privacy](docs/user/privacy.md).

## Download

Desktop builds are on the [latest release](https://github.com/Hemant5harma/PeerNotes/releases/latest) page. Android and the server are released separately: take the newest one on the [releases page](https://github.com/Hemant5harma/PeerNotes/releases). Every release has SHA-256 checksums.

| Platform    | Download                                                                                   | Notes                                             |
| ----------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| **Windows** | [Installer (`.exe`)](https://github.com/Hemant5harma/PeerNotes/releases/latest)            | Per-user install, no admin rights needed          |
| **macOS**   | [One-line installer](#one-line-installers)                                                 | Unsigned preview, Apple Silicon and Intel         |
| **Linux**   | [AppImage · `.deb` · `.pacman`](https://github.com/Hemant5harma/PeerNotes/releases/latest) | x86-64; see the [Linux guide](docs/user/linux.md) |
| **Android** | [APK](https://github.com/Hemant5harma/PeerNotes/releases)                                  | arm64 devices                                     |
| **Server**  | [`peernotes-server`](docs/self-hosting/server.md)                                          | Optional, for Linux (systemd or Docker)           |

### One-line installers

The installers download the right build for your machine, verify its checksum and install it. Read them first if you like: the [install guide](docs/user/install.md) explains every step, manual downloads and uninstalling.

Windows (PowerShell):

```powershell
irm https://github.com/Hemant5harma/PeerNotes/releases/latest/download/install.ps1 | iex
```

Linux and macOS:

```sh
curl -fsSL https://github.com/Hemant5harma/PeerNotes/releases/latest/download/install.sh | bash
```

## Getting started

1. Install PeerNotes and open it. Create a note; your Personal space is created for you.
2. Save your 24-word recovery phrase when the app offers it. It is the only way to restore your account.
3. To add a second device, install PeerNotes on it, then choose **Link a device** on the device you already use. Enter the **8-digit code** (or scan its QR) on the new device and approve it on the first. The code is single-use and expires after 10 minutes.
4. To share notes with someone, create a shared space and invite them the same way. You approve every join.

Guides: [getting started](docs/user/getting-started.md), [your devices and sharing](docs/user/accounts-and-sharing.md), [privacy](docs/user/privacy.md), [backup](docs/user/backup.md), [updates](docs/user/updates.md), [themes](docs/user/themes.md), [Linux](docs/user/linux.md), [AI access (MCP)](docs/user/mcp.md).

Where your data lives: **Windows** `%APPDATA%\PeerNotes\spaces`; **Android** the app's private document directory, under `/peernotes/spaces`.

## How it works

1. Every space (your Personal space, or one you share) is an **encrypted log** stored on each device in it.
2. Devices **find each other** on the public Hyperswarm DHT using a hash of the space's key, never the key itself.
3. They **connect directly** over an end-to-end encrypted connection and exchange the parts of the log the other is missing.
4. Edits **merge automatically**: note text character by character, everything else by the latest change.

```mermaid
flowchart LR
  A["Your device A<br/>(desktop or Android)"]
  B["Your device B"]
  C["A person you share a space with"]
  S["Optional self-hosted server<br/>(your own always-on device)"]
  DHT(("Hyperswarm / DHT<br/>discovery"))
  A <-->|"encrypted, direct"| B
  A <-->|"encrypted, direct"| C
  A <-->|"encrypted"| S
  B <-->|"encrypted"| S
  A -.-> DHT
  B -.-> DHT
  C -.-> DHT
  S -.-> DHT
```

### Under the hood

- **Storage and replication.** Each space is an [Autobase](https://github.com/holepunchto/autobase) of [Hypercore](https://github.com/holepunchto/hypercore) logs, one per writing device, encrypted at rest and in transit. The DHT learns IP addresses and hashed topic names, never your notes.
- **Merging.** Note bodies are [Yjs](https://yjs.dev) documents, so concurrent edits never overwrite each other. Other fields use last-writer-wins with a bound on future timestamps.
- **Identity.** Your account is a key pair derived from the 24-word phrase. Each linked device gets its own key, certified by the account, and only devices you approve can join.
- **The server** is just another device of your account that stays online. It is yours, not ours, and it can read your notes.

Details: [architecture](docs/developers/architecture.md), [threat model](docs/security/threat-model.md) and the [architecture decision records](docs/adr/README.md).

## AI access (MCP)

Enable **Settings → AI access** in the desktop app, then point your MCP client at the local HTTP server. Access is per space, every AI change is recorded in the note's history, and you can undo it. See [`docs/user/mcp.md`](docs/user/mcp.md) for Claude Desktop, Claude Code and Cursor configs.

## Self-hosted server (optional)

PeerNotes needs no server, but you can run your own: a small always-on peer (VPS, home server, Raspberry Pi) that keeps every space in sync around the clock, keeps images available when their device is offline, and hosts the MCP endpoint for AI access. It joins your account as a **trusted device that can read your notes**, so protect it like a laptop. See the [server guide](docs/self-hosting/server.md).

---

## For developers

### Prerequisites

- Node.js 24 (CI, `.nvmrc` and the server require it) and npm 10 or newer
- Git
- Android development requires Android Studio, JDK 17 and an arm64 device or arm64 emulator on Apple Silicon

### Setup and run

```bash
git clone https://github.com/Hemant5harma/PeerNotes.git
cd peernotes
npm ci                          # installs every workspace and generates the mobile editor bundle
cd apps/desktop && npm start    # run the desktop app
```

Run a second desktop instance with its own profile, to try sync on one machine, with `npm run start:b` in `apps/desktop`.

### Test

```bash
npm test          # every suite, from the repository root
npm run lint
npm run typecheck
```

[`docs/developers/test-baseline.md`](docs/developers/test-baseline.md) records what passes today. Android builds, signing, the server and the full list of checks are in [CONTRIBUTING.md](CONTRIBUTING.md).

### Project structure

```
packages/
  core/     sync engine (spaces, Yjs, search, attachments): CommonJS, runs in Node and Bare
  editor/   CodeMirror 6 editor, Markdown renderer, WebView bridge
  shared/   design tokens, theme and settings schemas, search parser, shortcuts (TypeScript)
  mcp/      local MCP server so an AI assistant can read and write notes
  server/   headless always-on peer (peernotes-server CLI; Docker and systemd)
apps/
  desktop/  Electron (Windows, macOS and Linux)
  mobile/   Expo / React Native (Android), with a Bare worklet that runs the engine
docs/       user, self-hosting, developer and security docs
```

### How changes are made

Small fixes go straight to a pull request. Larger features and behaviour changes start with an issue, so the approach is agreed before code is written. Every behaviour change comes with tests; the workflow is in [`docs/developers/workflow.md`](docs/developers/workflow.md).

### Tech stack

[Electron](https://www.electronjs.org) · [React](https://react.dev) · [React Native](https://reactnative.dev) · [Expo](https://expo.dev) · [Bare](https://bare.pears.com) · [Hyperswarm](https://github.com/holepunchto/hyperswarm) · [Autobase](https://github.com/holepunchto/autobase) · [Yjs](https://yjs.dev) · [CodeMirror 6](https://codemirror.net) · [Model Context Protocol](https://modelcontextprotocol.io)

## How this project was built: mostly with AI

Most of the PeerNotes code, tests and documentation were written by AI coding
assistants, directed and reviewed by one maintainer. Every change went through
automated tests and a review. Even so, AI-written code can contain mistakes that look right at first
glance, and one maintainer cannot catch everything.

**That is where you come in.** Please read the code with a critical eye,
especially the sync, encryption and pairing code in
[`packages/core`](packages/core). If something looks wrong, unclear or unsafe:

- report bugs and confusing behaviour as an [issue](https://github.com/Hemant5harma/PeerNotes/issues);
- report security problems privately, as described in [SECURITY.md](SECURITY.md);
- send fixes, tests and simplifications as pull requests;
- review open pull requests: a second pair of eyes is the most useful
  contribution right now.

The goal is a notes app people can trust with their private thoughts. Careful
human review is how it gets there.

## Contributors

[![Contributors](https://contrib.rocks/image?repo=Hemant5harma/PeerNotes)](https://github.com/Hemant5harma/PeerNotes/graphs/contributors)

## Contributing

Pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the five-minute setup, which changes need a proposal, and the checks CI runs. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md); every commit is signed off under the [Developer Certificate of Origin](https://developercert.org). For help, see [SUPPORT.md](SUPPORT.md). The project is run as described in [GOVERNANCE.md](GOVERNANCE.md).

## Security

Found a vulnerability? Report it privately as described in [SECURITY.md](SECURITY.md). Please do not open a public issue.

## License

PeerNotes is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for attributions.

The PeerNotes name and logo are not covered by that licence; see the [trademark policy](TRADEMARKS.md).
