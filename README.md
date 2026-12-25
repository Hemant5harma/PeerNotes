<div align="center">
  <br />
  <img src="brand/peernotes-logo.png" alt="PeerNotes logo" width="112" height="112" />

# PeerNotes

### Private Markdown notes that sync directly between your own devices.

No cloud, no account, no subscription. End-to-end encrypted, local-first and open source.

[![CI](https://github.com/Hemant5harma/PeerNotes/actions/workflows/ci.yml/badge.svg)](https://github.com/Hemant5harma/PeerNotes/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Hemant5harma/PeerNotes?label=release)](https://github.com/Hemant5harma/PeerNotes/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Hemant5harma/PeerNotes/total)](https://github.com/Hemant5harma/PeerNotes/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android-lightgrey)](#download)

[**Download**](#download) · [**Tour**](#tour) · [**All features**](#all-features) · [**How it works**](#how-it-works) · [**FAQ**](#faq) · [**Docs**](docs/README.md) · [**Discussions**](https://github.com/Hemant5harma/PeerNotes/discussions)

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-dark.webp" />
    <img src="docs/assets/readme/hero-light.webp" alt="PeerNotes on the desktop: spaces, folders and notes in the sidebar, and a shared travel note with a checklist, a table and a photo. Another person, Jo, is typing in the same note" width="100%" />
  </picture>

</div>

PeerNotes is a notes app for Windows, macOS, Linux and Android. Your notes live on your devices and travel straight from one to the other, encrypted. There is no PeerNotes server in the middle, so there is nothing to sign up for and nobody who can read what you write.

- **Yours.** Every device keeps a full copy of your notes, so they open instantly and work offline.
- **Private.** Notes are end-to-end encrypted between devices. No analytics, no telemetry.
- **Live.** Type on one device and it appears on the other. Two people can edit the same note at once and nobody's words are lost.
- **Plain Markdown.** With tables, tasks, diagrams, math and links between notes, edited in place.
- **Shareable.** Invite people to one space with an 8-digit code. Your Personal space can never be shared.
- **AI only if you want it.** Connect Claude, Cursor or another assistant, choose what it can see, and approve each change.

> [!WARNING]
> **PeerNotes is in beta: keep backups.** Formats and behaviour may still change. Nobody can recover a lost 24-word recovery phrase for you, and the code has not had an independent security audit. The [threat model](docs/security/threat-model.md) says what is and is not protected.

## Contents

[Tour](#tour) · [All features](#all-features) · [Desktop and Android](#desktop-and-android) · [Download](#download) · [Getting started](#getting-started) · [How it works](#how-it-works) · [AI access](#ai-access-mcp) · [Self-hosted server](#self-hosted-server-optional) · [FAQ](#faq) · [For developers](#for-developers) · [Open-source credits](#open-source-credits) · [Contributing](#contributing) · [License](#license)

## Tour

Every picture is the real desktop app with sample notes.

### 1 · Write in Markdown, see the result as you type

<table>
<tr>
<td width="50%"><img src="docs/assets/readme/editor-live.webp" alt="Live mode: a recipe note with an editable ingredients table, a rendered equation and a tip callout" /></td>
<td width="50%"><img src="docs/assets/readme/slash-menu.webp" alt="The slash menu open in a note, listing headings, lists, a checkbox, a table and more" /></td>
</tr>
<tr>
<td><b>Live, Source and Reading modes.</b> Live formats as you type, Source shows the raw Markdown, and Reading gives you a clean page. Tables are edited cell by cell and stay plain Markdown.</td>
<td><b>Type <code>/</code> to insert anything.</b> Headings, checklists, tables, code, callouts, images, files, math, Mermaid diagrams, footnotes and links to other notes.</td>
</tr>
</table>

### 2 · Keep two notes side by side

<img src="docs/assets/readme/split-view.webp" alt="Split view: two notes open next to each other in one window" width="100%" />

Right-click a note and choose **Open to the side**, press `Ctrl+Shift+O`, or drag a note to the right half of the editor.

### 3 · Write together, without a server

<img src="docs/assets/readme/live-sync.webp" alt="Animation of two PeerNotes windows side by side: Jo types a new checklist item in one, and it appears in Maya's window with Jo's named cursor" width="100%" />

Edits merge character by character, and you see the other person's cursor while they type. Edits made offline merge when the devices meet again.

<table>
<tr>
<td width="50%"><img src="docs/assets/readme/sharing.webp" alt="Share and members dialog: choose Admin, Editor or Viewer for a new invite, then create a code" /></td>
<td width="50%">

**You decide who gets in**

- Share one space, never your whole account.
- Pick a role: Admin, Editor or Viewer.
- Send an 8-digit code. It works once and expires after 10 minutes.
- Approve the person before they can join.
- Change a role or remove someone at any time. Notes they already have stay with them.

</td>
</tr>
</table>

### 4 · Find it, or go back in time

<table>
<tr>
<td width="50%"><img src="docs/assets/readme/search.webp" alt="Searching all notes, with matching notes listed as you type" /></td>
<td width="50%"><img src="docs/assets/readme/history.webp" alt="Version history of a note, with earlier versions that can be previewed and restored" /></td>
</tr>
<tr>
<td><b>Search the full text</b> of a space, on your device. The command palette (<code>Ctrl+K</code>) and quick switcher (<code>Ctrl+O</code>) reach everything from the keyboard.</td>
<td><b>Every note has a history.</b> Look at an earlier version, restore it, or copy it to a new note. PeerNotes also saves a version before an AI edit or a restore.</td>
</tr>
</table>

### 5 · Make it comfortable

<img src="docs/assets/readme/themes.webp" alt="The same note in six themes: PeerNotes, Paper, Nord, Catppuccin, Rosé Pine and Dracula" width="100%" />

Thirteen theme families, most with light and dark variants, plus writing fonts, text size, line spacing, margins, focus mode and typewriter scrolling. Automated tests check the contrast of every theme.

### 6 · Let an AI assistant help, on your terms

<table>
<tr>
<td width="50%"><img src="docs/assets/readme/ai-access.webp" alt="PeerNotes permissions for ChatGPT Desktop with a private folder and a preview of the two visible notes" /></td>
<td width="50%">

**Off until you turn it on**

- Connect ChatGPT Desktop, Claude Desktop or another MCP client. Enable handwriting separately for each connection.
- Choose spaces or folders and preview the notes each assistant can see.
- Mark notes and folders private to exclude them from both assistants.
- Review each desktop edit before it is saved.

[More on AI access](#ai-access-mcp)

</td>
</tr>
</table>

## All features

<table>
<tr><td valign="top" width="50%">

**Writing**

- Live, Source and Reading modes
- Tables you edit in place: add, move, align and resize columns
- Task lists, callouts, footnotes, highlights and code with syntax colours
- [Mermaid](https://mermaid.js.org) diagrams and [KaTeX](https://katex.org) math
- Slash menu, formatting toolbar and smart paste from web pages
- Find and replace inside a note
- Spell check, plus word count and reading time on desktop
- Focus mode and typewriter scrolling

**Organising**

- Spaces, with folders inside folders
- Pinned notes, `#tags` and daily notes
- `[[Links]]` between notes, with backlinks and previews
- Outline, links and details in one side panel
- Tabs, split view and three layouts (desktop)
- Full-text search for each space
- Undo after deleting a note or folder

**Images and files**

- Paste, drop or pick images and files
- Synced between devices and encrypted on disk
- Resize images inside a note

</td><td valign="top" width="50%">

**Sync**

- Direct device-to-device sync, on the same network or across the internet
- Live typing between open editors, with the other person's cursor
- Works offline and catches up when devices reconnect
- Background sync: tray on desktop, foreground service on Android
- Up to 10 devices per person
- Optional [always-on server](#self-hosted-server-optional) you run yourself

**Privacy and account**

- Encrypted on the way and in PeerNotes' storage
- One identity from a 24-word recovery phrase
- Devices linked with a one-time 8-digit code or its QR code
- Remove a device and erase its notes the next time it connects
- No analytics and no telemetry

**Sharing, export and backup**

- Shared spaces with Owner, Admin, Editor and Viewer roles
- Share a note as PDF, Markdown or plain text
- Export a whole space as Markdown (desktop)
- [Git backup](docs/user/backup.md) to your own private repository, encrypted or readable, with restore (desktop)

**AI and updates**

- Local [MCP server](docs/user/mcp.md) for searching, reading and saving notes
- Separate space and folder permissions, private exclusions and approval per change
- Signed updates, on a stable or beta channel

</td></tr>
</table>

### Desktop and Android

Both apps run the same sync engine and the same editor. A few things are only on one of them:

|                                                |   Desktop   |          Android           |
| ---------------------------------------------- | :---------: | :------------------------: |
| Notes, folders, search, history, daily notes   |     Yes     |            Yes             |
| Live, Source and Reading modes                 |     Yes     |            Yes             |
| Shared spaces, live editing, linking devices   |     Yes     |            Yes             |
| Themes and writing comfort settings            |     Yes     |            Yes             |
| Background sync                                | System tray | Notification you can pause |
| Tabs, split view, command palette              |     Yes     |             No             |
| Git backup and restore, whole-space export     |     Yes     |  Shows backup status only  |
| AI access (MCP)                                |     Yes     |             No             |
| Share text from other apps, launcher shortcuts |     No      |            Yes             |
| Scan a QR code to link a device                |     No      |            Yes             |

## Download

| Platform    | Get it                                                                                     | Notes                                                                          |
| ----------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| **Windows** | [Installer (`.exe`)](https://github.com/Hemant5harma/PeerNotes/releases/latest)            | 64-bit. No admin rights needed. Not code-signed yet, so SmartScreen may warn   |
| **macOS**   | [One-line installer](#one-line-installers)                                                 | Preview for Apple Silicon and Intel. Not signed or notarised by Apple          |
| **Linux**   | [AppImage · `.deb` · `.pacman`](https://github.com/Hemant5harma/PeerNotes/releases/latest) | x86-64. See the [Linux guide](docs/user/linux.md)                              |
| **Android** | [APK](https://github.com/Hemant5harma/PeerNotes/releases)                                  | 64-bit ARM phones and tablets. Take the newest release that has an `.apk` file |
| **Server**  | [`peernotes-server`](docs/self-hosting/server.md)                                          | Optional, for Linux (systemd or Docker)                                        |

The desktop app, the Android app and the server are released separately, so their version numbers can differ. Every release includes SHA-256 checksums.

### One-line installers

These download the right build for your computer, check its checksum and install it. Run the same command again to upgrade.

Windows (PowerShell):

```powershell
irm https://github.com/Hemant5harma/PeerNotes/releases/latest/download/install.ps1 | iex
```

Linux and macOS:

```sh
curl -fsSL https://github.com/Hemant5harma/PeerNotes/releases/latest/download/install.sh | bash
```

Want to read the script first, download by hand or uninstall? See the [install guide](docs/user/install.md).

## Getting started

1. **Install PeerNotes and write a note.** Your Personal space is created for you.
2. **Save your 24-word recovery phrase** when the app offers it. It is the only way to restore your account if you lose every device. Your notes come back from another device, your own server or a Git backup, so keep at least one of those.
3. **Add your phone or another computer.** Open **Settings → Your account & devices → Add a device**, type the 8-digit code on the new device (or scan the QR code on Android), then tap **Allow** on the first one.
4. **Share with someone.** Create a shared space, open **Share & members** and send them a code. Do not use _Add a device_ for other people: it gives them your whole account.

Guides: [getting started](docs/user/getting-started.md) · [devices and sharing](docs/user/accounts-and-sharing.md) · [privacy](docs/user/privacy.md) · [backup](docs/user/backup.md) · [updates](docs/user/updates.md) · [themes](docs/user/themes.md) · [Linux](docs/user/linux.md)

## How it works

```mermaid
flowchart LR
  A["Your computer"]
  B["Your phone"]
  C["Someone you share a space with"]
  S["Your own server<br/>(optional, always on)"]
  DHT(("Public DHT<br/>helps devices find<br/>each other"))
  A <-->|"encrypted, direct"| B
  A <-->|"encrypted, direct"| C
  A <-->|"encrypted"| S
  B <-->|"encrypted"| S
  A -.-> DHT
  B -.-> DHT
  C -.-> DHT
  S -.-> DHT
```

1. **Each space is an encrypted log** kept in full on every device that belongs to it.
2. **Devices find each other** on the public Hyperswarm network, using a hash of the space's key and never the key itself.
3. **They connect directly** over an encrypted connection and swap the parts the other is missing.
4. **Edits merge by themselves:** note text character by character, everything else by the latest change.

<details>
<summary><b>Under the hood</b></summary>

- **Storage and sync.** Each space is an [Autobase](https://github.com/holepunchto/autobase) of [Hypercore](https://github.com/holepunchto/hypercore) logs, one for each device that writes. The DHT sees IP addresses and hashed topic names, never your notes.
- **Merging.** Note bodies are [Yjs](https://yjs.dev) documents, so edits made at the same time never overwrite each other. Other fields use last-writer-wins, with a limit on timestamps from the future.
- **Identity.** Your account is a key pair made from the 24-word phrase. Each linked device gets its own key, certified by the account.
- **On your device.** The keys that open your notes are stored on the device too, so anyone who can use your unlocked device can read them. Protect it with a screen lock and disk encryption.

Read more: [architecture](docs/developers/architecture.md) · [threat model](docs/security/threat-model.md) · [design decisions](docs/adr/README.md)

</details>

## AI writing

On desktop and Android, open **Settings → AI writing** and choose **ChatGPT** to [use an eligible ChatGPT plan](docs/user/ai-writing.md#use-a-chatgpt-plan). Sign in through your browser, choose an available model and review its suggestions. A model that accepts images can transcribe a handwritten page after you confirm. The OpenAI API key option remains available separately.

## AI access (MCP)

Ask a compatible MCP assistant to find a plan, append a deadline or save action items from a conversation. Turn on **Settings → AI access**, connect an assistant and choose its spaces or folders. Each starts with no access.

Right-click a note or folder and choose **Make private from AI**. A private item stays hidden even if you grant access to its whole space. Desktop asks before every write. You can review recent activity and restore earlier versions.

The desktop connection runs on your computer. You can also allow each connection to [read saved handwritten pages](docs/user/mcp.md#share-saved-handwriting) as images. The assistant can send allowed text and images to its provider. Follow the [MCP guide](docs/user/mcp.md) for setup, privacy limits and the available tools.

## Self-hosted server (optional)

Two devices sync only while both are online. If yours rarely are, run a small always-on peer on a VPS, a home server or a Raspberry Pi. It keeps every space in sync around the clock, keeps images available, and can host AI access while your computer is off.

It joins your account as a **trusted device that can read your notes**, so protect it like a laptop. It needs no open inbound port to sync. See the [server guide](docs/self-hosting/server.md).

## FAQ

<details>
<summary><b>Is it really free?</b></summary>

Yes. PeerNotes is open source under Apache-2.0. There is no paid plan, and no service of ours that you would have to pay for.

</details>

<details>
<summary><b>Do both devices have to be online at the same time?</b></summary>

Yes, to sync with each other. You can always read and write offline, and changes are exchanged the next time both are online. An optional [server of your own](#self-hosted-server-optional) removes this limit.

</details>

<details>
<summary><b>What happens if I lose a device?</b></summary>

Your other devices still have all your notes. Remove the lost one in **Settings → Your account & devices**; it can also be told to erase its notes the next time it connects. If it is your only device, the recovery phrase restores your account but not the notes. Those need another device, your own server or a [Git backup](docs/user/backup.md).

</details>

<details>
<summary><b>Can I get my notes out?</b></summary>

Yes. Share or save any note as PDF, Markdown or plain text, or export a whole space as Markdown on the desktop. A readable Git backup is a folder of ordinary Markdown files.

</details>

<details>
<summary><b>Can I import my existing Markdown notes?</b></summary>

Not from the apps yet. You can paste Markdown or formatted text into a note.

</details>

<details>
<summary><b>Is there an iPhone app?</b></summary>

No. PeerNotes runs on Windows, macOS, Linux and Android.

</details>

<details>
<summary><b>Does PeerNotes contact any server?</b></summary>

It uses the public Hyperswarm network to find your devices, and asks GitHub whether there is an update; you can turn automatic update checks off. Neither receives your notes. The [privacy page](docs/user/privacy.md) has the details.

</details>

---

## For developers

You need **Node.js 24**, **npm 10 or newer** and **Git**. Android builds also need Android Studio, JDK 17 and an arm64 device.

```bash
git clone https://github.com/Hemant5harma/PeerNotes.git
cd PeerNotes
npm ci              # every workspace, one lockfile
cd apps/desktop
npm start           # run the desktop app
```

To try sync on one computer, run `npm run start:b` in `apps/desktop` for a second copy with its own profile.

From the repository root:

```bash
npm test            # every suite; the core suite takes several minutes
npm run lint
npm run typecheck
```

### Project structure

```
packages/
  core/     sync engine: spaces, merging, search, attachments (runs in Node and Bare)
  editor/   CodeMirror 6 editor and Markdown renderer, used by both apps
  shared/   design tokens, themes, settings and shortcuts
  mcp/      MCP server for AI assistants
  server/   always-on peer (peernotes-server; Docker and systemd)
apps/
  desktop/  Electron app for Windows, macOS and Linux
  mobile/   Expo / React Native app for Android
docs/       user, self-hosting, developer and security docs
```

Android builds, signing and the full list of checks are in [CONTRIBUTING.md](CONTRIBUTING.md). Start with the [architecture](docs/developers/architecture.md) if you want to change the engine.

## Open-source credits

PeerNotes stands on the work of these projects. Thank you to everyone who maintains them.

| Used for                    | Projects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sync and encryption         | [Hyperswarm](https://github.com/holepunchto/hyperswarm) · [Hypercore](https://github.com/holepunchto/hypercore) · [Autobase](https://github.com/holepunchto/autobase) · [Corestore](https://github.com/holepunchto/corestore) · [Hyperbee](https://github.com/holepunchto/hyperbee) · [Hyperblobs](https://github.com/holepunchto/hyperblobs) · [Protomux](https://github.com/holepunchto/protomux) · [blind-pairing](https://github.com/holepunchto/blind-pairing) · [sodium-native](https://github.com/holepunchto/sodium-native) |
| Merging edits               | [Yjs](https://yjs.dev) · [y-codemirror.next](https://github.com/yjs/y-codemirror.next)                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Editor                      | [CodeMirror 6](https://codemirror.net) · [Lezer](https://lezer.codemirror.net) · [markdown-it](https://github.com/markdown-it/markdown-it) · [Mermaid](https://mermaid.js.org) · [KaTeX](https://katex.org) · [highlight.js](https://highlightjs.org)                                                                                                                                                                                                                                                                               |
| Desktop app                 | [Electron](https://www.electronjs.org) · [React](https://react.dev) · [Radix UI](https://www.radix-ui.com) · [cmdk](https://github.com/pacocoursey/cmdk) · [electron-builder](https://www.electron.build) · [Vite](https://vite.dev)                                                                                                                                                                                                                                                                                                |
| Android app                 | [React Native](https://reactnative.dev) · [Expo](https://expo.dev) · [Bare](https://bare.pears.com) · [Notifee](https://github.com/invertase/notifee)                                                                                                                                                                                                                                                                                                                                                                               |
| Search, backup and recovery | [FlexSearch](https://github.com/nextapps-de/flexsearch) · [isomorphic-git](https://isomorphic-git.org) · [scure-bip39](https://github.com/paulmillr/scure-bip39)                                                                                                                                                                                                                                                                                                                                                                    |
| AI access                   | [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk) · [Zod](https://zod.dev)                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Icons and fonts             | [Lucide](https://lucide.dev) · [Source Serif 4](https://github.com/adobe-fonts/source-serif) · [Atkinson Hyperlegible Next](https://www.brailleinstitute.org/freefont/) · [JetBrains Mono](https://www.jetbrains.com/lp/mono/) · [Noto Devanagari](https://fonts.google.com/noto)                                                                                                                                                                                                                                                   |

Community themes: [Nord](https://www.nordtheme.com), [Catppuccin](https://github.com/catppuccin/palette), [Rosé Pine](https://github.com/rose-pine/palette), [Gruvbox](https://github.com/morhetz/gruvbox), [Solarized](https://github.com/altercation/solarized), [Tokyo Night](https://github.com/folke/tokyonight.nvim), [Dracula](https://draculatheme.com) and [GitHub Primer](https://primer.style). Some colours were adjusted for contrast; [themes](docs/user/themes.md) lists every change.

The full list of dependencies and their licences is in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

## How this project was built: mostly with AI

Most of the PeerNotes code, tests and documentation were written by AI coding assistants, directed and reviewed by one maintainer. Every change went through automated tests and a review. Even so, AI-written code can contain mistakes that look right at first glance, and one maintainer cannot catch everything.

**That is where you come in.** Please read the code with a critical eye, especially the sync, encryption and pairing code in [`packages/core`](packages/core). Bug reports, fixes, simplifications and reviews of open pull requests are all welcome.

## Contributing

Pull requests are welcome. Small fixes can go straight to a pull request; for a feature or a change in behaviour, please open an issue first. [CONTRIBUTING.md](CONTRIBUTING.md) has the setup, the checks CI runs and the commit sign-off. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

- **Questions and ideas:** [Discussions](https://github.com/Hemant5harma/PeerNotes/discussions) or [SUPPORT.md](SUPPORT.md)
- **Bugs:** [open an issue](https://github.com/Hemant5harma/PeerNotes/issues)
- **Security problems:** report them privately, as described in [SECURITY.md](SECURITY.md)
- **What changed:** [CHANGELOG.md](CHANGELOG.md) · **How the project is run:** [GOVERNANCE.md](GOVERNANCE.md)

[![Contributors](https://contrib.rocks/image?repo=Hemant5harma/PeerNotes)](https://github.com/Hemant5harma/PeerNotes/graphs/contributors)

## License

PeerNotes is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attributions.

The PeerNotes name and logo are not covered by that licence; see the [trademark policy](TRADEMARKS.md).
