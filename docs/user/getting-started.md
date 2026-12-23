# Getting started

## What PeerNotes is

PeerNotes is a notes app for Windows, macOS, Linux and Android. Your notes are Markdown, and they sync directly between your own devices with end-to-end encryption. PeerNotes keeps your account and notes on your devices. You can run your own always-on server to sync with devices that connect at different times. You can also run a local MCP server to let an AI assistant read and write your notes.

## Install

You find the builds on the project's [releases page](https://github.com/Hemant5harma/PeerNotes/releases) on GitHub. Download the build for your platform, install it and open it.

- **Windows** — the installer, which installs PeerNotes for your user account.
- **macOS** — a preview for Apple Silicon and Intel, installed with one command; see the [install guide](install.md). It is not signed or notarised by Apple.
- **Linux** — an AppImage, a `.deb` package or a `.pacman` package; see the [Linux guide](linux.md) for how to install and run each one.
- **Android** — the Android app, with the same sync engine, for arm64 devices.

## First run: the Personal space

Open the app and create a note; your Personal space is created for you. It holds your own folders, notes, settings and identity, and it stays with your devices.

On Android, after entering your name, choose **Write my first note** to open a new note in your Personal space, or **Save recovery phrase now** to write down and check your 24 words. You can also save them later under **Settings → Account & devices**.

## Your recovery phrase

Your 24-word recovery phrase restores your account on a new device. Write the words down in order and keep them private. You can also save a recovery file with a password.

To get your notes back, you also need another device or your own always-on server that still has a copy. Keep that device or server online while the notes download.

## Link another device

To add a second device, choose **Link a device** on a device you already use. You get an 8-digit code and a QR code; enter or scan it on the new device, and approve on the first.

The code works once and lives for up to 10 minutes, and you must tap **Allow** on the device you already use before anything is shared. The QR code holds the same 8-digit code and needs the same approval. Keep both private, and check the device name before you allow it: a linked device gets your whole account.

If a shared space says **Waiting for approval**, open PeerNotes on another of your devices that can edit that space. Editing becomes available once the devices sync. If you were invited as a viewer, ask an admin of the space to let you edit.

Use a device that can make changes in the space to leave or delete it. When you leave, an owner deletes the space, or an admin removes you, it disappears from your list right away. PeerNotes keeps the local copy until the removal is confirmed. If syncing reverses the removal, the space returns to the list.

If a device disconnects before you approve its request to join, it can use the same code again before the code expires.

If PeerNotes says this device was removed, log out under **Settings → Account & devices**, then link it again from a device you still use. Logging out erases this device’s copy. Any text that hasn’t synced will be lost.

If you try to log out while your other devices are offline, PeerNotes briefly waits for one to connect. If none connects, you can cancel or erase this device. If the connection drops after removal starts, PeerNotes tells you that this device was removed and lets you finish erasing it.

## Sync status on Android

**Saved here** means your note is saved on this device. If this is the only device in the space, the editor shows **Only on this device**. If you're offline, you can keep writing and sync when you're back online.

PeerNotes briefly looks for other devices when it starts or comes back online. **Waiting for other devices** means none is connected to the space. **Up to date** means at least one connected device or always-on server has received your saved note changes, and this device has caught up with the changes that device has shared. Other devices may still need to catch up.

When other devices are out of reach, open PeerNotes on both devices at the same time. An always-on server lets them sync at different times. Tap the editor status for details and a link to **Your devices**.

## Background sync on Android

You can change background sync under **Settings → Account & devices**. On Android 15 and later, sync rests after about five and a half hours in the background. Open PeerNotes to start syncing again.

PeerNotes may ask for notification permission after you link a device or turn on background sync. If you allow notifications, PeerNotes can let you know when sync is resting.

## Share a space with someone

A shared space is a folder you share; everyone invited to it can see everything in it. People join with an 8-digit code or its QR code. A code works once and expires after 10 minutes, and an admin must allow every join. Share codes privately. Each member has a role: Admin, Editor or Viewer.

If you remove someone, their changes stop reaching the space once the other devices learn about it — but notes they already have stay with them.

On Android, a new note shows its space and folder before you start writing. Tap the destination to change it. PeerNotes remembers the last folder you used to create a note or move a draft in each space.

When you share text from another Android app to PeerNotes, the confirmation shows where the text will be saved. If it will go into a shared space, the confirmation names who can read it.

## Share or export a note

- **Desktop** — click the share button above the note, or open the note menu and choose **Share or export…**. Next to PDF, Markdown or Plain text, choose **Copy file** to paste the file into a chat, email or folder, or **Save…** to keep it.
- **Android** — open the note menu and tap **Share** or **Save to device**, then pick a format. To send the note title and body directly in a message, choose **Share** → **Message text**.

**PDF** keeps the rendered layout, including images, diagrams and math. **Markdown** keeps the editable Markdown source and embeds available note images in the file. **Plain text** keeps the words in a simple text file without images or rich formatting.

## Desktop shortcuts

- Press Ctrl+Shift+D (Cmd+Shift+D on macOS) to open today's daily note from anywhere in the workspace.
- To see two notes side by side, right-click a note and choose **Open to the side**, press Ctrl+Shift+O (Cmd+Shift+O on macOS), or drag a note or tab to either edge of the editor. The shortcut opens a note picker when there is no other open or recently viewed note. Press it again to separate the tabs.
- A split tab shows both titles. Click a title or pane to focus it. Opening a note from the list, search, or a link replaces the focused note. The previous note moves into its own tab unless it was a temporary preview. Drag onto either pane to replace the note on that side.
- Drag the divider to resize the panes, or double-click it to make them equal. The divider menu and the tab's right-click menu let you swap sides, separate tabs, or close one note. Ctrl+W (Cmd+W on macOS) closes the focused half.
- Each space remembers its split tabs and divider positions when you restart. In a narrow window, click either title to switch between the two notes. Widen the window to see both again.
- In Live or Source mode, press Ctrl+D (Cmd+D on macOS) to select the word at the caret.
  Press it again to add the next occurrence. If text is already selected, the first press adds the next match.

## Where to go next

- [Privacy](privacy.md): what the app does and does not do with your data.
- [Git backup](backup.md): an opt-in backup of your notes to a private Git repository of your own.
- [Themes](themes.md): how themes work and where the palettes come from.
- [Your devices and sharing](accounts-and-sharing.md): add your own devices, share a space and choose roles.
- [Install guide](install.md): what the installers do, manual downloads and uninstalling.
- [Updates](updates.md): how the apps update themselves.
- [Linux install](linux.md): install, run and verify on Linux.
- [AI access (MCP)](mcp.md): connect an AI assistant to your notes.
- [Self-hosted server](../self-hosting/server.md): run an always-on peer of your own, so sync does not need two devices online at once.
