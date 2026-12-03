# PeerNotes Git backup

An opt-in backup of your notes to a **private Git repository** (GitHub by default, any Git host works). The repository is organised like the app: spaces, then folders, then one Markdown file per note, with attachments alongside. Git history is the backup history.

Desktop (Windows, Linux) pushes backups. Android shows the status only.

## Privacy modes

| Mode                       | What is in the repository                                                                    | Who can read it                                                  |
| -------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **Encrypted** (default)    | Folder and note **names are visible**. Note text, properties and attachments are encrypted.  | Only someone with your backup key.                               |
| **Encrypted + hide names** | Opaque IDs only (`data/<space>/<noteId>.enc`). The tree is stored in the encrypted manifest. | Only someone with your backup key. Restorable in PeerNotes only. |
| **Readable**               | Plain Markdown and plain attachment files. Opens in Obsidian or any editor.                  | Anyone with access to the repository, including the Git host.    |

Encryption is libsodium `crypto_secretstream_xchacha20poly1305`, one stream per file, with a random 32-byte backup key.

### The backup key

- Created when you enable an encrypted backup. Stored in your **Personal space** (so all your devices can restore or take over) and saved in the **backup key file** (`recovery.kit` → `backupKey`).
- **Without the key an encrypted backup cannot be read.** Save the backup key file (Settings → Backup).
- Changing the key is not supported yet. Old commits stay readable only with the key they were made with.

## Setting up

You need a **private** repository. PeerNotes refuses to push when GitHub reports the repository is public (checked before every push).

### Token mode (GitHub)

1. GitHub, Settings, Developer settings, Personal access tokens, **Fine-grained tokens**, Generate new token. (screenshot placeholder)
2. Repository access: **Only select repositories**, pick the backup repository. (screenshot placeholder)
3. Permissions, Repository permissions: **Contents: Read and write**. Nothing else. (screenshot placeholder)
4. Paste the token into PeerNotes. The desktop app stores it with the operating system's secure storage (Electron `safeStorage`). The core never writes it to disk, logs, the repository, or the status.
5. Choose "Create a private repository for me" (default name `peernotes-backup`; the token then needs permission to create repositories) or paste an existing repository URL.

The repository URL is stored **without** credentials. URLs that contain `user:password@` are rejected.

### System Git and SSH mode

Uses the `git` on your PATH and your existing SSH keys (`git@host:owner/repo.git` or `ssh://...`). PeerNotes never sees the key. Git is run non-interactively (`GIT_TERMINAL_PROMPT=0`, `ssh -o BatchMode=yes`), so the key must work without a passphrase prompt (use an agent). Any Git host works (GitLab, Gitea, Codeberg, self-hosted). The public-repository check applies to github.com URLs only.

## What is backed up, and when

- **Personal space** always. **Shared spaces** only if you are an **admin** of them (other people's notes in that space are included).
- Not included: the trash (deleted notes and folders are removed from the repository on the next backup; they remain in Git history), PeerNotes note versions, keys, tokens, device lists.
- **When:** about 5 minutes after you stop editing, daily at 02:00 (configurable), and **Back up now**. If nothing changed, no commit is made.
- **One backup device per repository.** Other devices show the status and can **Take over**. Two devices never push to the same repository.
- Every backup is one commit: `Backup 2026-10-29 11:05 · 12 changed, 1 added, 2 removed · <device label>`. Very large first backups are split into several commits of at most 500 MB.

### Limits

- Attachments up to **50 MB** per file by default (setting, maximum **95 MB**; GitHub rejects files over 100 MB). Larger files are skipped, flagged in the manifest, and listed in the backup report. No Git LFS.
- Names are sanitised for every file system: `/ \ : * ? " < > |` and control characters become `_`, trailing dots and spaces are removed, names are cut at 120 characters, Windows reserved names (`CON`, `NUL`, `COM1` ...) get a trailing `_`. Name collisions (including case-only) get ` (2)`, ` (3)` in a stable order.

## Repository layout

```
README.md
.peernotes/backup.json            format, mode, device, key check
.peernotes/manifest.json(.enc)    full tree: ids, order, icons, colors, properties, attachments
Personal/Work/Clients/Acme.md(.enc)
Personal/_attachments/<hash>.webp(.enc)
Family trip/...                   shared space, if enabled
```

Hide-names mode uses `data/<spaceShortId>/<noteId>.enc` and `data/<spaceShortId>/a/<hash>.enc`.

Each note file starts with front-matter that merges PeerNotes fields with the note's own properties:

```markdown
---
peernotes_id: 9b1e...
created: 2026-10-20T09:14:00Z
updated: 2026-10-29T11:02:00Z
pinned: true
status: active
---
```

`created`, `updated`, `pinned`, `favorite` are added only if the note has no such key itself; `peernotes_injected` records which ones were added so restore removes exactly those. Restoring gives back the **identical** note text.

A rename or move of a note keeps its bytes and shows up as a pure Git rename.

## Statuses

`ok`, `running`, `paused`, `taken-over` (backups run on another device), `diverged` (the repository changed outside PeerNotes: nothing is pushed, nothing is merged or force-pushed; **Take over with a new repository branch** starts a fresh `peernotes-<date>` branch), `error` (one-line reason; transient network failures retry after 1, 2, 5, 10, 30 minutes and show `error` after 3 failures).

## Restore

Any desktop device, including a fresh install:

1. Enter the repository URL and sign in (token or SSH). The repository is cloned shallowly into a temporary folder.
2. For encrypted backups provide the **backup key** (taken from this device's Personal space automatically if present, otherwise from the backup key file). It is verified against `keyCheck` before anything is decrypted.
3. Preview: spaces, number of notes, folders, attachments, skipped attachments, date of the last backup.
4. Choose **Restore as new space(s)** (default; names get " (restored)") or **Merge into existing space** (matched by note id; the newer version wins; if the note also changed here after the backup, the backup version is added as "... (from backup)").
5. Folders, notes (ids kept), order, icons, colors, pin and favorite, properties, tags, attachments (bytes verified), and smart folders (restored into your Personal space) are imported. Settings, themes and snippets are imported only if you ask for them.
6. A report lists restored, skipped and failed items. The temporary clone is deleted.

A readable-mode repository can also be imported with "Import Markdown folder" (no manifest needed), but the manifest restore is exact.

The repository is treated as untrusted input on restore: paths are validated, symlinks are refused, checksums are verified.

## For developers

- Code: `packages/core/lib/backup/` (`paths`, `markdown`, `manifest`, `crypto`, `key`, `git`, `github`, `snapshot`, `runner`, `scheduler`, `restore`, `index`). Node/Electron only; `core.backup` loads it through a computed `require` so the Android bundle never traces it.
- RPC: `backup.setup`, `backup.test`, `backup.status`, `backup.now`, `backup.pause`, `backup.disable`, `backup.takeOver`, `backup.report`, `backup.restorePreview`, `backup.restore`. Event: `backup.changed` (payload = status).
- The token is supplied per call (`token` parameter) or once with `core.backup.setToken(token)`; the desktop shell keeps it in `safeStorage` and passes it in. Status never contains tokens, keys or credentials.
- Config and status live in the Personal space settings `backup.config` and `backup.status` (shared with all devices); the key is `backup.key`. These settings are never exported into the manifest.
- Engines: `isomorphic-git` 1.44.8 for token mode over HTTPS, system `git` for SSH mode (and for local paths in tests).
- Tests: `packages/core/test/backup-unit.test.js` (pure functions), `backup-git.test.js` and `backup-git-integration.test.js` (integration against a local bare repository, plus a local smart-HTTP server for token mode; no network).
