# History, excerpts and the daily note (core)

Engine: `packages/core` (v2 spaces core). Implements version history
("history everywhere"), note-list excerpts and `daily.open`.

## 1. Note version history

A version is a snapshot of a note's full Markdown text. It lives in the space
view like every other record, so it is written through the normal Autobase apply
path and replicates to the account's other devices (desktop sees Android history
and vice versa).

### Record format (unchanged wire schema)

Event `note.version` (already in schema v2): `{ noteId, label, text, author }`.

- View key: `ver/<noteId>/<ts as 16 hex>/<eventId>` -> `{ label, text, writer, author }`
- `text` = base64 of `deflate(utf8 Markdown)` (fflate), limit 2 MiB compressed.
- `versionId` = the event id (32 hex). `createdAt` = event `ts` (ms).
- `deviceId` = `writer` (the device's writer key); `deviceName` = that device's
  current label in the space (`device.label`).
- `kind` is derived, no new wire fields:

| kind      | stored as                                                              |
| --------- | ---------------------------------------------------------------------- |
| `auto`    | `label: null`, `author: 'user'` (or `'import'` for imported revisions) |
| `named`   | `label: "<text>"`, `author: 'user'`                                    |
| `restore` | `author: 'restore'` (label "Before restore")                           |
| `ai`      | `author: 'ai'` (label e.g. "Edited by AI (Claude Desktop)")            |

### When snapshots are taken (done in the core, before the change is written)

- Always on note create (when the initial text is not empty).
- Auto: on a text change (`notes.updateText`, `notes.update` with a raw Yjs
  update), if the newest snapshot of that note is >= 10 minutes old, or none
  exists, the text **as it is just before that change** is snapshotted. That is
  the end state of the previous editing burst, so no burst is lost; during
  continuous editing you get one snapshot per 10 minutes. Identical-to-newest or
  empty text is not snapshotted. A failed snapshot never fails the edit.
- `ai`: `notes.updateText` / `core.noteUpdate` accept optional `author: 'ai'` and
  `label`; this always snapshots the pre-edit text with kind `ai`.
- `named`: `notes.saveVersion`. `restore`: `notes.restoreVersion`.
- Retention: at most 200 `auto` snapshots per note (constant `MAX_AUTO_VERSIONS`).
  Pruning happens inside apply (deterministic, so every device prunes the same
  versions). `named`, `restore` and `ai` are never pruned.
- Time source: `new SpacesCore({ now })` injects the clock (default `Date.now`);
  it feeds both the 10-minute gap and every event timestamp.
- Viewers: no snapshots are written by read-only members.

### RPCs

All take `spaceId` (hex64) and `noteId` (hex32); `versionId` is hex32.

| method                                                 | result                                                                                                                                                                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notes.history {spaceId, noteId}`                      | `[{versionId, createdAt, deviceId, deviceName, kind, label, size}]`, newest first, no text. `size` = UTF-8 bytes.                                                                                                   |
| `notes.version {spaceId, noteId, versionId}`           | `{versionId, noteId, createdAt, deviceId, deviceName, kind, label, size, text}`                                                                                                                                     |
| `notes.saveVersion {spaceId, noteId, label}`           | named snapshot of the current text -> `{versionId, noteId, createdAt, deviceId, deviceName, kind:'named', label, size}`. Label is cleaned (control chars removed, 40 chars max); empty -> "Saved version".          |
| `notes.restoreVersion {spaceId, noteId, versionId}`    | snapshots the current text first (kind `restore`), then sets the note text via the normal `updateText` path -> `{noteId, restoredVersionId, backupVersionId}`. Restoring the `restore` snapshot undoes the restore. |
| `notes.copyVersionAsNote {spaceId, noteId, versionId}` | new note `"<name> (copy)"` in the same folder -> `{noteId, folderId}`                                                                                                                                               |

Desktop Note Info calls `notes.historySummary {spaceId, noteId}`. It returns
`{recent, oldestCreatedAt}` with the first three history entries in the same
order, omitting `size`. The oldest timestamp is null when there are no versions.
The reader scans at most four version records and never inflates snapshot text.
Opening full history still uses `notes.history` and includes the byte counts.

Errors: `NOT_FOUND` (note / version), `NOT_WRITABLE` (read-only member or
non-writable space, for save / restore / copy), `INVALID_INPUT` (params).
History and version reads work for read-only members.

## 2. Excerpts

`notes.list` / `notes.get` results carry `excerpt`: the first ~140 characters of
the body as plain text. Skipped / stripped: front matter, a first `# Title`
line equal to the note name (case/space-insensitive), heading markers,
emphasis, inline code, links (keep text), images, wiki links (keep label),
fence markers (code content is kept), list markers, task boxes, quotes,
horizontal rules. Implementation: `lib/excerpt.js` (`excerptOf(text, name)`).

Storage: a note record field `excerpt` (+ `excerptStamp`, LWW), set by the new
event `note.excerpt { noteId, excerpt }` (view record only; an old client that
does not know the type marks it invalid and ignores it). The core writes it
after `createText` / `create` / `updateText` (inline, only when it changed) and
for raw Yjs updates in the background (coalesced per note). Listing never loads
Yjs docs.

Existing notes (no stored excerpt): the list returns `''` for them and, on a
writable space, fills up to 50 per `notes.list` call in the background (once per
note per session), so the next list has them. Renaming a note does not refresh
its excerpt (the title-skip rule uses the name at the last write); the next
edit does. After a concurrent merge the stored excerpt is the last writer's view
until the next edit.

## 3. Daily note

`daily.open {spaceId, date?: 'YYYY-MM-DD'}` -> `{noteId, folderId, created}`.
Default date = today in local time (from the core clock). Matches the mobile
Today screen: a top-level, non-deleted folder named `Daily` and a note named the
ISO date (created with empty text).

- Existing folder is reused (if several, the smallest folderId). Existing note
  with that name in the folder is reused (earliest createdAt).
- Determinism: new ids are derived from `hash(spaceId[/date])`, and
  `folder.create` / `note.create` in apply are now **idempotent on the id** (a
  repeated create is ignored instead of resetting the record). Two devices that
  create the same day offline therefore converge on one folder and one note.
  If duplicates exist anyway (for example a `Daily` folder created by hand),
  readers pick the smallest folderId / earliest note deterministically.
- If the derived id is already taken by a deleted or moved record, a fresh
  random id is used (so a deleted day note is replaced, not resurrected).
- Calls on one core are serialized, so concurrent `daily.open` calls create
  exactly one note. Read-only members get `NOT_WRITABLE` only when something
  would have to be created.
