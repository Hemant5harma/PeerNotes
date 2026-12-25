# Changelog

All notable changes to PeerNotes are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.8] - 2026-12-25

### Upgrade notes

- Update linked devices and self-hosted servers before using handwriting or AI privacy. Older editors can damage handwriting by editing it as text. Older AI endpoints may ignore privacy marks.
- Reconnect desktop assistants and review each connection’s grants. Handwriting access is off by default.
- Desktop and Android users already on 0.3.0 betas keep their newer version. The updater does not downgrade them to 0.2.8.

### Added

- Create multipage handwritten notes on Android, export images or PDFs and view saved pages on desktop. Turn on live preview for a note to show pen movements as you write.
- Create, preview and sync personal themes across desktop and Android.
- Desktop handwriting follows the active theme, with an original white paper option and a full-screen presentation mode.
- Desktop and Android can [use an eligible ChatGPT plan](docs/user/ai-writing.md#use-a-chatgpt-plan) for AI writing and confirmed single-page handwriting transcription. Sign in through your browser and pick an available model. Existing API-key providers remain available.
- Desktop supports [other MCP clients](docs/user/mcp.md#other-mcp-client) alongside ChatGPT Desktop and Claude Desktop. Each connection has independent grants and a separate switch for saved handwriting images. Private notes stay hidden.

### Changed

- Android can send edits while previous saves await confirmation. Recovery preserves the order of pending edits. Desktop loads less note history and both editors request less metadata.
- Desktop and Android have updated navigation and note controls. Self-hosted MCP checks permissions on each request and respects private notes and folders.

### Fixed

- Live handwriting preview connects successive pen positions on desktop. Android keeps the active pen stroke consistent with the saved line.
- Assistant text tools mask imported ink logs even when text precedes the ink header. Keep older MCP endpoints disabled until upgraded and synced.

## [Desktop and Android 0.3.0-beta.3] - 2026-12-24

### Added

- Desktop can show pen and highlighter strokes as you write on Android. Open the same handwritten note on both devices, then turn on **Note options → Live handwriting preview** on Android.
- The preview starts off and resets when you close the note. Connected desktop viewers can briefly see marks you cancel. If the connection slows down, the preview may skip points. Completed strokes still save and sync normally.

## [Desktop and Android 0.3.0-beta.2] - 2026-12-24

### Added

- Android can create multipage handwritten notes with a pen or finger, change paper styles and export PNGs or PDFs. Desktop displays the synced pages read-only.
- Preview, create and sync personal themes. Each device can apply its own theme and motion preferences.
- Desktop can connect to ChatGPT and Claude through local MCP. Give each assistant its own permissions, preview accessible notes and approve each change. Mark notes or folders private from AI to exclude them from assistant access and built-in AI writing.

### Changed

- Android can send new edits while earlier saves await confirmation. Recovery keeps unconfirmed edits in order, and the editors load less metadata for titles, history and attachments.
- Desktop and Android have updated note controls, navigation and layout.
- Reconnect existing desktop assistants and review permissions before using the new access settings. Older clients and servers do not enforce the new privacy marks. Disable older AI endpoints before testing.

### Testing the beta

- Back up important notes and update linked devices before testing handwriting. Older apps can show raw pen records. Editing them as text can damage a notebook.
- Select Beta in Settings → Updates on each device. Switching back to Stable does not downgrade an installed beta.

## [Desktop and Android 0.2.7] - 2026-12-22

### Added

- AI writing on desktop and Android. One button cleans up, summarises, finds tasks, suggests a title or folder, fixes grammar, shortens, expands or translates. It is off until you connect your own provider, shows the result before changing the note, and can be undone. Works with OpenAI, Claude, Gemini, DeepSeek, OpenCode, OpenRouter, Ollama or another compatible address.
- Android has a pen drawing beta, off by default under Settings, Beta. Drawings are saved as images in the note, can be edited again on Android and open on every device.

### Changed

- Desktop split view now joins two notes in one tab. The note you open goes to the side you are using, notes and tabs can be dragged to either edge, and the tab menu can swap, separate or close a side.
- Both apps say why a space cannot be edited instead of only showing it as read-only.

- Linked notes update without re-reading every note in the space after each change, so an open note info panel uses far less processor time and battery in large spaces.
- Note lists read only the notes that changed instead of the whole space after every save.
- Creating or importing a note saves it in one step, which is faster and never leaves an empty note behind if its text cannot be saved.
- The search index builds with about a quarter of the processor time and uses less than half the memory in a space with 1,000 notes. Results and their order are unchanged.

### Fixed

- Desktop keeps custom AI keys separate for each provider address, including different paths on the same host.
- OpenCode connection tests explain that a public model list cannot confirm access to a model.
- Cancelling a log out, or logging out while no other device can receive it, no longer leaves the device able only to view its shared spaces.
- Leaving or deleting a space keeps the local copy until the removal has been recorded.
- Approving a device that has already disconnected no longer uses up its code.

## [Mobile 0.2.6] - 2026-12-20

### Fixed

- Android can again choose a folder for a new note, and share, duplicate, save to the device or show details of a note that is open for editing. These stopped with "Couldn't save · Retry" or "The editor did not finish saving", although the note's text was saved.

## [0.2.5] - 2026-12-20

### Added

- Desktop split view shows two notes side by side. Use Open to the side, Ctrl/Cmd+Shift+O, or drag a note or tab to the right half of the editor.
- Desktop shows the note's space and folders above the editor while the sidebar is closed.
- Desktop can copy a note as a PDF, Markdown or plain text file to paste into a chat, email or folder, or save it.
- Android can share a note as a PDF, Markdown or plain text file, or save it to the device.
- Android offers Undo for ten seconds after any note is deleted, including from inside the note.
- Android search shows the matching sentence and opens the note there. Tapping a tag in Reading view searches for it.
- Android shows the space and folder of a new note and of text shared from other apps, and says who can read it in a shared space.

### Changed

- The desktop sidebar is simpler and stays manageable with many spaces and folders.
- A single note exported as Markdown keeps the note exactly as written, without added metadata, and includes its images in the file. "Export as Markdown" on desktop is now "Share or export…".
- Sync status says "Up to date" only when a connected device has your notes, and "Waiting for other devices" when none is connected.
- Android first launch is shorter, and recovery wording explains what the phrase can and cannot restore.
- Android shows a note's text at once while the editor starts, and the editor starts faster.
- Android Home, folders and search reopen where you left them.
- Android release APKs are much smaller to download and support arm64 only. Native libraries are compressed in the APK and unpacked when the app is installed.
- The desktop app, the Android app and the server can now be released separately, so
  their version numbers can differ. Each one checks its own update feed. A server that
  sets `PEERNOTES_UPDATE_FEED` to a mirror must now mirror `server-stable.json` and
  `server-beta.json` with their `.sig` files.
- The Devices list shows the version of the app itself, not of the shared sync engine.

### Fixed

- Desktop shortcuts such as Ctrl+N, Ctrl+P and Ctrl+F work again while a note is open.
- A desktop note title that could not be saved is kept when you open another note, and is no longer lost.
- Quitting the desktop app no longer discards edits that could not be saved. PeerNotes stays open and lets you try again or quit anyway.
- Android saves waiting edits together, so Back no longer stalls after fast typing.
- Android reopens the editor with your unsaved edits when the system closes it.
- Android reports the sync engine as stuck only when it does not answer.
- Android background sync rests before the system's six-hour limit instead of crashing.
- Android says when notes could not be loaded instead of showing an empty list.
- Android adds several photos one at a time and names any it could not read.

## [0.2.0] - 2026-12-16

### Added

- Desktop shows live word and selection counts, character counts, and reading time in the status bar.
- Desktop adds line spacing, margins, sentence and paragraph focus, and typewriter scrolling for writing notes.
- Android shows common editing actions in a short keyboard toolbar with reorder and hide controls in Settings.
- Android opens the same Insert sheet from the keyboard toolbar and the note menu.
- Android supports hardware shortcuts for formatting, lists, Find, Undo and Redo, with a shortcut list in the note menu.
- Android lets you move between the title and body with the keyboard.

### Changed

- The desktop Daily note shortcut is now Ctrl+Shift+D (Cmd+Shift+D on macOS).

### Fixed

- Desktop keeps the current editor view on reload and protects note bodies from unexpected clears.
- Delete and F2 act on the focused folder in the desktop sidebar.
- New desktop notes put the cursor in the title.
- The desktop image viewer keeps keyboard focus in the dialog and returns it to the image on close.
- Live Preview and table commands leave display math alone.
- Live tables render with trailing spaces on the divider or Windows line endings.
- One-column tables in blockquotes keep their rows in Live Preview.
- Find highlights matches inside Live table cells and scrolls them into view.
- The Add Row and Add Column shortcuts work from a focused Live table cell.
- Live tables keep short words together and scroll sideways only when needed.
- Typing in prose is faster in large notes with Live tables.
- Undoing a slash command preserves the text you typed before it.
- Pasting a link whose label is a URL keeps the link's original destination.
- Pasting formatted text keeps literal Markdown markers and dollar signs as text.
- Block slash commands stay inside the quote or list item where you use them.
- Desktop Reading matches Live's heading sizes, link and highlight colours, completed tasks, and line width.
- Reading keeps headings visible below an unfinished Mermaid fence.
- Live hides front matter in notes that start with a UTF-8 byte order mark.
- Empty checklist items show a checkbox in Live and Reading.
- Mermaid previews fit better in notes, follow light and dark mode, and centre the Edit button in Live.
- Desktop Reading adds a Copy button to indented code blocks.
- Android finishes typing before saving and leaving a note.
- Android recovers unsaved note edits the next time you open the note.
- Android keeps a note open while attachments are being added and preserves special characters in file names.
- Android offers a retry when the editor cannot finish reloading.
- Escape closes Find when its search field is focused on Android.
- TalkBack stays in Details when the sheet covers the editor on Android.
- Android gives image upload Retry and Remove buttons larger touch targets and visible keyboard focus.
- Writing Focus uses Ctrl+Alt+Shift+F (Cmd+Alt+Shift+F on macOS), leaving Replace on its own shortcut.
- On macOS, Option+Left and Option+Right move by word, Cmd+Option+Left and Cmd+Option+Right navigate note history, and Control text shortcuts work in the editor. The desktop shortcut recorder also keeps Shift.
- On desktop, Escape closes editor suggestions and table menus before closing Find.
- Desktop Find matches keep their highlight colours in Writing Focus.
- F6 and Shift+F6 move between visible desktop panes in both directions, including Note Info.
- Desktop note titles honor the saved spellcheck setting when opened.
- The desktop command palette hides write actions in read-only spaces, labels the Reading toggle, and hides writing controls in Reading.
- The macOS formatting toolbar shows Cmd+Shift+Z for Redo.
- The save indicator shows Unsaved changes while edits wait to be saved.
- Spellcheck stays responsive in notes with many dollar signs and skips numeric math such as `$2+2$`.
- Desktop screen readers announce the note editor by name.
- Desktop and Android remember your place in each note and keep it when switching between Reading and editing.
- Desktop and Android can find text in note titles and bodies in every mode, with match counts, search options, and body replacement while editing.
- Collaborator names appear briefly after typing and while you hover over their caret.
- Desktop and Android clear collaborator cursors when they leave the editor and quickly hide disconnected cursors.
- Live tables keep your caret and selection in place when a collaborator edits the same cell.
- Live table controls appear on the table you are using.
- Live tables have a cell menu for rows, columns, alignment, and formatting. Open it with a right-click, Shift+F10, or a long-press on the cell options button.
- Live table buttons work with Enter and Space.
- Up and Down move through wrapped text before leaving a Live table cell.
- Live column widths save on drag release. Cancelling restores the previous widths, and read-only notes block resizing and row creation.
- Undo reverses each Live table action separately.
- Delete and Backspace select a Live table before deleting it. Backspace on the following line enters the last cell.
- Inactive Live tables use paragraph spacing.
- Desktop and Android ask before creating a note from a missing wikilink.
- Desktop previews linked notes on Ctrl/Cmd-hover or after a short hover in Reading mode.
- Desktop Live mode shows a Ctrl/Cmd-click hint when you click a link without a modifier.
- The desktop outline follows the current section while editing or reading and keeps the active heading in view.
- The desktop note info panel updates when the note changes instead of rereading it twice a second.
- Desktop supports dropping or pasting files into notes and opens their attachment cards in Live and Reading.
- Android tables wrap at word boundaries and scroll sideways in Live and Reading. Live shows table controls while editing a cell and keeps that cell in view.
- Android shows one message when Paste image cannot read the clipboard or finds no image.
- Android checklists have larger checkbox targets and dim completed items in Live and Reading.
- Android Reading code blocks keep Copy inside the block and remember which blocks you wrap.
- The Android Reading toolbar hides again when you scroll down after tapping to show it.
- Android draft titles leave out Markdown formatting.
- On Android tablets, Details opens beside the editor.
- Android shows a thumbnail and upload progress for each picked photo, with Retry and Remove when an upload fails.
- Android opens file attachment links from Reading and Live.
- Android keeps peer edits that arrive while the editor reloads.
- Desktop and Android: Reading and Live show numbered footnotes and let you jump to their definitions.
- Desktop and Android: foldable callouts open and close independently in Reading and Live.
- Desktop and Android show images, file cards, and note links for wiki embeds in Reading and Live.
- Desktop and Android preserve formatting when pasting rich text into notes.
- Desktop uses Ctrl+Shift+V (Cmd+Shift+V on macOS) to paste plain text.
- Pasting a URL over selected text creates a link even when the label or URL contains special characters.
- Undo reverses a text paste in one step without undoing nearby typing.
- Enter moves an empty nested list item up one level and ends a top-level list without leaving spaces.
- Typing task shortcuts creates checked or unchecked tasks, with or without a bullet prefix.
- Enter starts an unchecked task after a completed task in ordered and unordered lists.
- Tab aligns nested items with the parent text and keeps indentation inside blockquotes.
- Undo or an immediate Backspace restores the exact text typed before autoformat.
- Autoformat preserves all cursors when typing with multiple selections.
- Inserting or deleting items keeps sequential ordered lists numbered and preserves custom numbering.
- Inline Code keeps backticks in the selection by using a longer fence.
- Heading, quote and list commands format the first line when it’s blank.
- Dividers inserted after text leave a blank line so the text stays a paragraph.
- The slash menu stays closed inside code and front matter.
- The slash menu opens file pickers for images and attachments and adds note links, math blocks, Mermaid diagrams, headings 4–6 and footnotes.
- Note link completion preserves existing aliases and headings, handles special characters in titles and suggests headings.
- Desktop and Android formatting bars show the styles applied to the cursor or selection, including mixed selections.
- The Android keyboard bar shows body formatting controls only while editing the note body.
- The editor recognises indented code blocks and keeps the prose after inline code in the normal formatting bar.
- Live mode opens complete link destinations and supports reference links.
- Live mode shows checkboxes for ordered tasks, and Reading keeps non-task markers as text.
- Live mode recognises nested callouts, and Reading preserves their escaped text and entities.
- Live mode keeps code literal and continues previewing after malformed backtick fences.
- Live mode renders quoted tables and uses the same inline formatting as Reading in cells.
- Live image previews recognise escaped URLs and sizes written with inline formatting.
- Live wikilinks show the page name when the alias is blank or the target includes a heading.
- Live mode preserves links and highlights inside emphasis and renders multiline highlights.
- Live mode formats headings in quotes and lists and hides Markdown hard-break markers.
- Live mode recognises tags after quote markers and non-breaking spaces.
- Live mode displays literal HTML and decodes entities when the cursor is elsewhere.
- Live mode previews closed Mermaid diagrams in quotes and lists and keeps headings visible after an unfinished diagram.
- Live mode updates visible formatting faster when typing in long notes.
- Live mode renders equations on desktop and Android and previews display equations while you edit them.
- Reading mode renders equations once with the correct fonts on desktop and Android.
- Reading mode keeps prices, ticker symbols and escaped dollar signs as text.
- Display equations can follow text directly or appear in lists. Unclosed equations stay as text,
  and escaped dollar signs inside equations render correctly.
- Jumping to a display equation in Reading mode scrolls to its opening line.
- Desktop and Android: Reading styles tables, callouts, quotes, links, tags, and highlighted code for light and dark themes.
- Desktop and Android: wide tables and code scroll inside the note, and text wraps in fixed-width table columns.
- Desktop and Android: fenced code blocks in Reading have a Copy button.
- Mermaid syntax errors show a short message, and Live mode keeps the last valid diagram visible.
- Live mode shows Mermaid diagrams below their source as you type and offers an Edit button.
- Mermaid diagrams update when the app switches between light and dark.
- Switching notes skips queued Mermaid renders for the previous note.
- Reading updates keep unchanged Mermaid diagrams on screen, even in notes with many diagrams.
- Wide Mermaid diagrams scroll within the note, and Gantt charts use the note column width.
- On Android, tap a Mermaid diagram in Reading to pan and zoom full screen.
- Desktop and Android show local saves separately from the open note’s sync status.
- Desktop: undo and redo survive open-note reloads when the refreshed note includes the current edits.
- On desktop, Ctrl+D (Cmd+D on macOS) selects the next occurrence in the editor.
- Desktop: viewers of a read-only space can no longer tick tasks, resize images or reset
  an image's size in Live mode. No formatting command or table key edits a read-only
  note on any platform.
- Desktop: viewers of a read-only space can follow `[[links]]` to notes that exist.
- Desktop: `[[Note#Heading]]` and `[[#Heading]]` links scroll to the heading.
- Desktop: the Outline in the note info panel scrolls the note in Reading mode.
- The Bold, Italic and Code buttons (desktop toolbar and Android keyboard bar) now act
  like Ctrl+B, Ctrl+I and Ctrl+Shift+C: a caret inside a word formats the word, and
  Italic on bold text no longer removes the bold. Pressing Code again removes the code
  fences it added.
- Making several paragraphs tasks or headings no longer adds `- [ ]` or `#` to the
  blank lines between them.
- macOS: shortcuts work with Cmd (Cmd+B, Cmd+N, ...), and tooltips show Cmd.
- Desktop: clicking an image that has not finished syncing says so, and clicking it
  again tries again.
- Desktop: the image menu works with the keyboard (arrow keys, Esc), and Esc closes the
  image viewer.
- Android: leaving a note saves the last body edits, including composed text,
  and warns if the editor does not finish saving.
- Android: delayed title updates no longer erase characters while typing.
- Android: leaving a note waits for a pending rename and warns if it fails.
- Editing a Live table cell no longer corrupts notes with Windows line endings.
- Live tables stop before headings and other blocks and keep rows with no pipes.
- Concurrent cell edits and row insertions keep changes in the intended cells.
- Clearing the first cell keeps the other cells in their columns.
- Editing table rows or columns keeps collaborator edits elsewhere in the table.
- Adding rows keeps the note compact, even when the table contains long cells.
- Resizing or moving table columns leaves extra cells hidden and preserves their text.
- Resizing, formatting and moving table columns preserve code spans with escaped pipes.
- Live tables inside list items keep their indentation when edited.
- Tab and Shift-Tab in Source mode move between table cells without reformatting. Tab adds only the next cell on short rows.
- Format Table aligns wide characters, emoji and combining marks, and limits padding for long cells.
- Live mode recognises table width comments across blank lines, as Reading mode does.
- Notes that start with a horizontal rule keep their text in Live, Reading, previews, and Markdown imports.
- Reading opens notes with deeply nested properties and shows those values as text.
- Failed image uploads and pasted images that couldn't be read show a working retry button.
- Reopened notes show a removable message for interrupted image uploads.
- Android: late upload replies cannot attach the wrong photo after the editor reloads.
- Android: picked photos appear in selection order, with the caret after the last photo.
- Read-only notes reject image inserts and upload completions.
- Undo removes an uploaded image in one step.
- Backspace and Delete remove the entire pending image and cancel its upload.
- Pasted images use the original paste location even if the caret moves during decoding.

## [0.1.1] - 2026-12-06

### Added

- Android: a redesigned app, built for comfortable writing and reading first. The
  desktop app is unchanged.
  - A bottom bar with Spaces, Search and Today, and a New note button that creates
    the note in the open folder. Long-press it for a quick checklist.
  - A Library sidebar with your spaces, All notes and the folder tree, plus a space
    switcher on Home.
  - The editor and reading view use Source Serif 4, Atkinson Hyperlegible Next and
    JetBrains Mono. A Typography sheet sets text size, line spacing, margins and
    font, and offers focus mode and typewriter scrolling.
  - Find in note, a keyboard toolbar you can reorder, and an insert panel.
  - A Details sheet with the note's outline, links, history and info, shown as a
    side pane on tablets.
  - Keep my place: Home shows a Resume card that reopens the note at the line you
    left.
  - Select mode on Home and in folders to pin, move or delete many notes at once,
    with one Undo.
  - New notes show where they will be saved, so you can change the space and folder
    before you start writing.
  - Settings are grouped into pages and can be searched. New settings: the default
    view (Live or Reading) and the keyboard toolbar.

### Changed

- Android: faster lists, search and typing. Note lists show stored previews instead
  of loading every note, search queries spaces in parallel, and the editor passes on only
  each change instead of the whole note text.
- Android: New note moved from Home's floating button to the bottom bar.
- Android: notes without a preview yet show a blank line instead of "No text yet".

### Security

- Linking a device by code: a peer that received this device's confirmation and then
  disconnected without answering no longer escapes the attempt limit, and several peers
  trying at the same time can no longer test more codes than the limit allows.
- Restore from backup: the saved GitHub token is only sent to https://github.com
  repositories, and a token typed for a restore is used for that restore only; it no
  longer replaces the token that scheduled backups use (desktop and core).
- Restore from backup: a Git host can no longer swap an encrypted backup for a readable
  one it wrote itself. A readable backup is refused when this repository is set up for
  encrypted backups or a backup key was typed for the restore.
- Restore from backup: attachments whose bytes do not match their hash are not
  imported, and restore copies left on disk by an unfinished restore are deleted at the
  next start.
- Updates: an old signed update feed served again (for example by a network attacker)
  is reported as stale instead of "up to date", and is never installed. Each device
  remembers the newest version it has seen per channel.
- Desktop: "Save image" names the file only from known image types, so an attachment
  called `photo.js` is saved as `photo.gif`, not as a script.
- Android: `peernotes://new` and `peernotes://today` links ask before creating a note.
- A shared note with one very long line, a long run of spaces, unclosed `[^` or `[[`
  runs, or long runs of brackets no longer freezes the desktop note list, the note info
  panel or the reading view.
- AI (MCP): reading an attachment as text no longer loads an attachment whose size is
  unknown.
- Updated tar to 8.0.2 and minimatch to 11.0.10 (desktop and Android build tooling)
  for published security advisories.

### Fixed

- Account: an identity file in an unknown (for example newer) format is never replaced
  by a new identity, which would lose the account. A corrupt identity file is kept
  aside as `identity.json.corrupt-<time>` before a new one is created.
- Desktop (Windows): notes being edited are saved when Windows shuts down, restarts or
  logs off.
- The reading view no longer fails on a link whose text contains a footnote, wiki link,
  tag, math or highlight, such as `[see [^1]](https://…)`.
- Search finds notes while its index is still being built, keeps up with edits without
  rebuilding the whole index, and no longer waits indefinitely in a busy shared space.
- Git backup reads each note once instead of twice, and backup folders whose path
  contains spaces (for example `C:\Users\Jane Doe\Backups`) work.
- Invites: expired invite records are cleaned up instead of piling up forever.
- Big notes (over 16 KiB) take much less storage per editing session: they are saved
  to the sync log less often, up to 10 s after typing stops instead of 1 s. Devices
  connected live still see every keystroke at once, and closing a note or the app
  still saves straight away.
- AI (MCP): editing tools work on notes longer than 200,000 characters, and the
  activity log keeps the newest 1,000 entries instead of growing forever.
- Server: after a logout or an erase from another device, the server exits with code
  78 and systemd no longer restarts it every 5 seconds. Servers updated automatically
  get the new systemd setting too; Docker users stop the container
  (`docker compose stop peernotes`).
- Server installer: `--version` installs the requested version (before, it always
  downloaded the default one), the default download works, failed downloads leave no
  temporary files, and the `--mcp-domain` Caddy proxy can bind ports 80 and 443 and keep
  its certificates. The default install no longer leaves the server bundle in `/`, and
  MCP requests through the proxy are no longer rejected with 403.
- Android: "Pause" on the sync notification stops background sync right away and stays
  paused after the app restarts.
- Android: text shared from another app and cut to 20,000 characters now says so before
  saving.
- Android: opening an attachment keeps its real name and type instead of saving every
  file as `.jpg`; old downloaded update files are deleted.
- Android: large replies between the app and its sync engine are decoded in linear
  time.
- Android: the APK carries version code 2; 0.1.0 shipped with Expo's default of 1.
- Android: when two `peernotes://new` or `peernotes://today` links arrive together,
  PeerNotes asks about them one at a time; before, the second question replaced the
  first.
- Android: viewers no longer see editing controls, and new notes and the launcher
  shortcut respect read-only spaces.
- Android: a damaged setting value no longer crashes Settings, and the notification's
  Pause and the background sync switch always agree.
- Android: the welcome note of a new account shows its preview line.

### Removed

- The unused search-query parser in `@peernotes/shared`.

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
