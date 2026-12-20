# Getting started

## What PeerNotes is

PeerNotes is a notes app for Windows, Linux and Android. Your notes are Markdown, and they sync directly between your own devices — peer-to-peer and end-to-end encrypted, with no PeerNotes cloud and no PeerNotes account. Two things are optional: an always-on server you run yourself, so sync does not need two devices online at once, and a local MCP server that lets an AI assistant read and write your notes.

## Install

You find the builds on the project's [releases page](https://github.com/Hemant5harma/PeerNotes/releases) on GitHub. Download the build for your platform, install it and open it.

- **Windows** — the installer, which installs PeerNotes for your user account.
- **Linux** — an AppImage, a `.deb` package or a `.pacman` package; see the [Linux guide](linux.md) for how to install and run each one.
- **Android** — the Android app, with the same sync engine, for arm64 devices.

## First run: the Personal space

Open the app and create a note; your Personal space is created for you. It holds your own folders, notes, settings and identity, and it stays with your devices.

## Your recovery phrase

Your account is one identity, and that identity can be written down as a 24-word recovery phrase. The same 24 words always stand for the same identity, so the phrase is how you restore your account on a new device. When the app offers you the phrase, write it down and keep it private: the phrase opens your account.

Restoring from the phrase needs at least one other device of your account to be online — there is no cloud copy. And if you lose the phrase, it cannot be recovered by anyone.

## Link another device

To add a second device, choose **Link a device** on a device you already use. You get an 8-digit code and a QR code; enter or scan it on the new device, and approve on the first.

The 8-digit code works once and lives for up to 10 minutes, and the device you already use must tap **Allow** before anything is shared. The QR code is different: it holds a single-use invite, so anyone who can photograph the screen within those 10 minutes can join without approval. Do not share a screenshot of the QR code.

## Share a space with someone

A shared space is a folder you share; everyone invited to it can see everything in it. People join through single-use invites that expire after 24 hours, and invites are secrets, so share them privately. Each member has a role: Admin, Editor or Viewer.

If you remove someone, their changes stop reaching the space once the other devices learn about it — but notes they already have stay with them.

## Share or export a note

- **Desktop** — click the share button above the note, or open the note menu and choose **Share or export…**. Next to PDF, Markdown or Plain text, choose **Copy file** to paste the file into a chat, email or folder, or **Save…** to keep it.
- **Android** — open the note menu and tap **Share** or **Save to device**, then pick a format. To send the note title and body directly in a message, choose **Share** → **Message text**.

**PDF** keeps the rendered layout, including images, diagrams and math. **Markdown** keeps the editable Markdown source and embeds available note images in the file. **Plain text** keeps the words in a simple text file without images or rich formatting.

## Desktop shortcuts

- Press Ctrl+Shift+D (Cmd+Shift+D on macOS) to open today's daily note from anywhere in the workspace.
- In Live or Source mode, press Ctrl+D (Cmd+D on macOS) to select the word at the caret.
  Press it again to add the next occurrence. If text is already selected, the first press adds the next match.

## Where to go next

- [Privacy](privacy.md): what the app does and does not do with your data.
- [Git backup](backup.md): an opt-in backup of your notes to a private Git repository of your own.
- [Themes](themes.md): how themes work and where the palettes come from.
- [Linux install](linux.md): install, run and verify on Linux.
- [AI access (MCP)](mcp.md): connect an AI assistant to your notes.
- [Self-hosted server](../self-hosting/server.md): run an always-on peer of your own, so sync does not need two devices online at once.
