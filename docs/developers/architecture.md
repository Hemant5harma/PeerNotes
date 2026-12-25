# Architecture

How PeerNotes is put together. For behaviour, see the
[user guides](../user/); for security properties see the
[threat model](../security/threat-model.md); for the reasons behind the big
choices see the [ADRs](../adr/).

## Components

One npm workspace (`packages/*`, `apps/*`), one root lockfile.

| Path                                    | What it is                                                                                                                                                                            | Runs in                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `packages/core` (`@peernotes/core`)     | The sync engine: spaces, notes, sharing, accounts, search, attachments, backup. CommonJS JavaScript. Entry: `SpacesCore` (`lib/core.js`) and `createDispatcher` (`lib/dispatcher.js`) | Node (desktop, server) and Bare (Android) |
| `packages/shared` (`@peernotes/shared`) | TypeScript: design tokens, theme and settings schemas, note info, shortcuts                                                                                                           | Wherever UI or tooling needs it           |
| `packages/editor` (`@peernotes/editor`) | CodeMirror 6 editor with Yjs binding, Markdown rendering and the WebView bridge                                                                                                       | Desktop renderer; Android WebView         |
| `packages/mcp` (`@peernotes/mcp`)       | The Model Context Protocol server: HTTP host, tool adapter, permissions, activity log                                                                                                 | Desktop main process (bundled), server    |
| `packages/server` (`@peernotes/server`) | The optional always-on peer: `peernotes-server` CLI, control socket, systemd and Docker deployment                                                                                    | Node 24 on your own hardware              |
| `apps/desktop` (`peernotes-desktop`)    | Electron app (Windows, macOS, Linux): React + Vite renderer, main process, tray, packaging                                                                                            | Electron                                  |
| `apps/mobile` (`peernotes-mobile`)      | Expo / React Native app (Android) with a Bare worklet that hosts the engine                                                                                                           | React Native + Bare                       |

The apps import `@peernotes/core`, `@peernotes/shared` and `@peernotes/editor`
by package name through the workspace links. There are no copies and no sync
scripts.

CodeMirror splits note text on LF and keeps existing carriage returns so its
offsets match Yjs. Enter inserts LF, so a note can have both LF and CRLF line
endings after editing. Live tables and Reading mode handle both.

## Data model

- **Account.** One person identity: an Ed25519 key pair derived from a 32-byte
  seed, which is also the 24-word recovery phrase. All devices of a person share
  it. See [accounts](accounts.md).
- **Device.** One install. It has its own swarm (network) key and, per space,
  its own writer core. A device belongs to a person in each space it is in.
- **Space.** The unit of sharing and replication. A space is one
  [Autobase](https://github.com/holepunchto/autobase) (`packages/core/lib/space.js`):
  every device that may write appends events to its own core, and Autobase
  linearises them. Each space has its own 32-byte encryption key and its own
  discovery key. Two kinds exist:
  - **Personal** space: your own folders and notes plus account-only data
    (settings, themes, snippets, the keys of your shared spaces, device
    requests).
  - **Shared** space: a folder tree you share. Members have a role: admin,
    editor or viewer.
- **View.** A deterministic Hyperbee built by the Autobase `apply` function
  (`lib/apply.js`) from the event log. It holds people, devices, folders,
  notes, versions, attachment records, settings and counters. Every device
  that applies the same events holds the same view. Key layout: `lib/keys.js`.
- **Events.** JSON records with a type (`note.create`, `note.update`,
  `member.add`, `device.add`, ...) validated by `lib/schema.js`. Metadata fields
  (names, labels, order) are last-writer-wins registers stamped by
  (timestamp, writer, event id) (`lib/stamp.js`).
- **Notes.** A note's body is a Yjs document (a `Y.Text`) carried as a list of
  `note.update` events (compressed Yjs updates). The view keeps individual
  updates under `yu/` and compacted merged state under `ys/<note>`. Reads use
  `ys/`, falling back to merging `yu/` for older notes until their next update
  builds the compacted state. Concurrent edits merge at character level. The
  engine also caches in-memory documents, pinning open notes. Named and
  automatic versions are `note.version` events.
- **Attachments.** An `attachment.add` event records a content hash (BLAKE2b-256)
  and the location of the bytes in the writing device's Hyperblobs core. The
  bytes themselves replicate separately from the log.
- **On disk** (`<data>`): `registry.json` (the list of spaces), `secrets/`
  (identity and space keys), `invites/`, `account.json`, and `corestore/` (all
  replicated cores, one namespace per space plus one for blobs). Pending local
  edits live in `<data>/journal/<localId>.log`, one journal per space.

## Sync flow

1. On start, `SpacesCore.open()` loads the identity, opens a Corestore, starts
   Hyperswarm with a per-device key, opens each space from the registry and
   joins its discovery key as both client and server. Journalled edits are
   replayed into durable commits before new writes are accepted.
2. When Hyperswarm connects to a peer, the engine replicates the Corestore over
   that Noise-secured connection and attaches the account, presence, live and
   pairing channels to it, plus Autobase's wakeup protocol, which tells peers which
   writers have new blocks. Every device builds each space's view from the whole
   log (fast-forward is off), so it keeps a complete copy and can read every note
   after its peers go offline.
3. The host calls `notes.open` / `notes.close` to pin or unpin the cached
   document and update live subscriptions. The editor flushes merged Yjs deltas
   every 50 ms through `notes.update`. Android dispatches these in order, with
   up to eight live requests in flight per editor. For edits already queued
   at the start of a drain, recovery can send up to 64 requests concurrently.
   Both paths share a 256 KiB limit on outstanding base64 payloads. A larger
   update travels alone. Each reply frees its slot. On the first
   failure the editor stops sending, waits for outstanding replies and keeps
   the unacknowledged edits in order for recovery and retry.

   The engine applies each delta to its cached document. A delta waiting for
   a Yjs dependency still goes into the journal, even if the document emits
   no change yet. The journal groups appends and fsyncs for up to 250 ms.
   A due commit starts its pending group early. A save or a duplicate retry
   waits for the journal sync or, if that fails, a durable commit.

4. **Live path.** When a peer subscribes to the note, the engine signs each update
   with the origin writer's key, seals the frame with a key derived from the
   space key, and sends it on `peernotes/live/1` to peers with the note open.
   Each receiver checks the signature and authorizes the origin writer against
   its own view: an active device of an active editor or admin. Peers forward
   accepted frames unchanged to other subscribed peers, keeping the origin
   signature. Every receiver checks the origin again. Live frames are not
   stored in the log or view.
5. **Durable path.** The engine commits pending local edits when typing pauses
   for 1 s, after 3 s of continuous typing, at 64 KiB pending, or on note close,
   engine close or suspend. It normally merges edits into one `note.update`.
   Each update may contain up to 256 KiB of decoded Yjs data. If merging
   exceeds this limit, the engine groups consecutive edits into smaller events
   and submits them together in one append. For notes over
   16 KiB the 1 s and 3 s deadlines grow with note size, up to 10 s and 30 s,
   because each commit rewrites the note's whole snapshot
   ([ADR 0004](../adr/0004-note-storage-growth.md)). `Space.write`
   serialises and validates the event before appending it to this device's
   writer core. Replication carries it to all peers, including offline peers
   when they reconnect and older peers without the live channel. Text, AI and
   restore writes commit immediately, after any pending editor edits. Committed
   journal entries are removed. Excerpts refresh from the cached document at
   commit time; automatic snapshots and named versions keep their existing
   behaviour.
6. Each device's Autobase applies durable events through `apply.js`, which
   validates and authorizes every event again. One Hyperbee batch holds the
   view writes for each apply call. Note updates maintain `ys/` alongside `yu/`.
   Rejected events are counted and skipped. The durable log remains the source
   of truth.
7. The engine emits `space.changed` for view changes and `note.remoteUpdate`
   for new remote text. Cached documents merge both live and durable updates;
   only new content is emitted, so the durable copy of an edit already received
   live does not reach the editor twice. A bounded cache of signature ids
   suppresses duplicate frames and stops forwarding loops. The desktop's 5 s safety
   poll uses `notes.diff` with the editor's state vector to fetch only missing
   changes. Membership or device removal and role changes drop the space's
   cached documents and emit `note.reload`. Hosts fetch the refreshed state
   with `notes.diff` and replay unsent local edits. Desktop keeps its current
   editor and undo history when the refreshed state includes the editor's
   Yjs history. If the refresh drops live changes, desktop rebuilds from the
   refreshed state. Android waits for composition to finish, flushes edits
   through the WebView bridge, and remounts the WebView, clearing undo history.
8. A scheduler (`lib/scheduler.js`) rediscovers peers after network changes,
   wake or resume, backing off while a space has no connected peer.

The `SpacesCore` option `liveSync` defaults to `true`. Setting it to `false`
disables the live channel, journal and commit batching. Each editor flush then
commits through the durable path. Compacted state and batched view writes still
apply.

```mermaid
flowchart TB
  subgraph host["Host process (desktop main / Bare worklet / server)"]
    D["Dispatcher (RPC)"]
    C["SpacesCore"]
    DOC["In-memory Yjs documents"]
    J["Local journal (250 ms fsync groups)"]
    L["Live channel (signed + sealed)"]
    S1["Space (Autobase + Hyperbee view)"]
    B["Hyperblobs (attachments)"]
    AM["AccountManager"]
    SW["Hyperswarm"]
    D --> C
    C --> DOC
    DOC --> J
    DOC --> L
    J -->|"merged durable commits"| S1
    C --> B
    C --> AM
    C --> SW
    L <-->|"peernotes/live/1"| SW
    S1 <-->|"core replication"| SW
  end
  UI["UI: React renderer / React Native + WebView editor"] -->|"JSON-RPC (IPC)"| D
  MCP["MCP host (packages/mcp)"] --> D
  SW <-->|"Noise-encrypted, via DHT"| PEERS["Other devices, members, optional server"]
```

## How the apps use the packages

- **Desktop.** The Electron main process (`apps/desktop/main/main.js`)
  `require`s `@peernotes/core`, opens `SpacesCore` on the user's data directory
  with an OS-keystore codec, and serves the renderer through a preload bridge
  (`contextIsolation` on, sandbox on, `peernotes:invoke` / `peernotes:event`).
  The MCP host is bundled from `packages/mcp` into `main/mcp-lib.cjs` by
  `npm run build:mcp` and started in the same process when AI access is on.
  This also packages the stdio helper, ChatGPT plugin, Claude extension and
  skill in `apps/desktop/main/assistants/`. The host authenticates each
  assistant and passes a trusted permissions callback to the restricted
  dispatcher. `packages/core/lib/ai-access.js` applies the current space role,
  folder grants and Personal exclusions before returning data or appending
  an approved edit. Built-in writing on both platforms checks the same marks.
  Each desktop MCP client has a separate key and handwriting switch. When enabled,
  core resolves one saved page under the same read policy. The desktop MCP
  host renders it in memory and returns a PNG with page number and count.
  The self-hosted endpoint never enables this tool.
  The same build bundles the shared AI writing provider client into `main/ai-lib.cjs`.
  Only main makes desktop provider requests. ChatGPT plan access uses the
  shared OAuth and Responses client with a temporary loopback listener and
  device keystore on each platform. A confirmed transcription uses the
  built-in AI privacy check independently of MCP folder grants.
  AI writing uses device-local settings and
  OS-encrypted provider keys, with session memory as the fallback.
  The renderer is built by Vite from `apps/desktop/src` and imports
  `@peernotes/shared` and `@peernotes/editor`.
- **Mobile.** The React Native side never touches the engine directly. A Bare
  worklet (`apps/mobile/backend/worklet.js`) runs `SpacesCore` and speaks
  newline-delimited JSON-RPC over `BareKit` IPC; `apps/mobile/src/backend.ts` is
  the client. The editor runs in a WebView built from `packages/editor`. The
  Android pen drawing beta opens a separate offline WebView. It stores drawings
  as ordinary PNG attachments with a bounded stroke-data chunk for editing.

  Android requests `notes.titles` for wiki links. It receives unique,
  trimmed titles from visible notes and sorts them in the UI locale.
  Both editors use `attachments.metadata` for embeds. The response carries
  only the hash, name, MIME type and size of active attachments.

  Standalone handwritten notes use a separate native Expo view in
  `apps/mobile/modules/ink`. Android handles motion events, pressure, palm
  cancellation and drawing locally. The app checkpoints finished operations
  while the Bare worklet appends them through the existing Yjs journal and live
  channel. Each bounded operation is a complete JSON line after a version marker
  in the Markdown body. This preserves ink in the existing history and Git backup
  paths without changing the space format. It also means existing whole-note
  snapshot and version size limits still apply. The shared reader validates
  records, replays actions by ID in Yjs order and ignores duplicate IDs. Erasing
  names observed stroke IDs. Undo toggles an action by ID. Removing a page hides
  its strokes until the page is restored. Desktop uses the same reader for a
  read-only preview.

  An opt-in Android handwriting session can send up to 25 position updates
  per second plus cancellations. A second message slot on the live channel
  carries explicit viewer subscriptions and signed, encrypted previews.
  Preview signatures use a separate domain. Only direct subscribers with the
  note open receive previews. The same editor authorization applies, with an
  independent rate limit. Congested streams skip previews. Desktop renders
  bounded, overlapping segments on a temporary layer until cancellation,
  expiry or the saved page image loads. These events bypass Yjs, the journal,
  history, backup and relay.

- **Server.** `packages/server` opens `SpacesCore` headless (no Personal space of
  its own; it uses the one it received when linked), starts attachment seeding,
  the MCP host and a local control socket.

## Build outputs

| Output                             | Command (from the repo root)                                                                                                 | Where it lands                                                        |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Windows installer (NSIS, per-user) | `npm run dist -w peernotes-desktop`                                                                                          | `apps/desktop/release/`                                               |
| Linux AppImage, deb, pacman        | `npm run dist:linux -w peernotes-desktop` (on Linux)                                                                         | `apps/desktop/release/`                                               |
| Android release APK                | `npm run prepare:android -w peernotes-mobile`, `npx expo prebuild --platform android --clean`, then Gradle `assembleRelease` | `apps/mobile/android/app/build/outputs/apk/release/`                  |
| Server bundle                      | `npm run pack:server`                                                                                                        | `release/server/`                                                     |
| Bare backend bundle (mobile)       | `npm run bundle:backend -w peernotes-mobile`                                                                                 | `apps/mobile/bundle/app.bundle.mjs` (generated)                       |
| Mobile drawing HTML                | `npm run build:editor -w peernotes-mobile`                                                                                   | `apps/mobile/src/generated/drawingHtml.ts` (generated, not committed) |
| Mobile editor HTML                 | `npm run build:editor -w peernotes-mobile`                                                                                   | `apps/mobile/src/generated/editorHtml.ts` (generated, not committed)  |

Icons and the splash come from `brand/` (see [brand/README.md](../../brand/README.md)); after changing them, run `npx expo prebuild --platform android --clean` from `apps/mobile` so `android/` drops stale template images.

Build and signing details: [CONTRIBUTING.md](../../CONTRIBUTING.md#build-an-android-release-apk).
The server image recipe is `packages/server/Dockerfile`
([server guide](../self-hosting/server.md)).
