# PeerNotes mobile redesign inventory

At commit `12ad7dc`, the mobile app has **26 registered routes, 3 bottom tabs, 8 settings whose schema includes `mobile`, and 13 theme families with 24 actual colour variants**. The mobile UI also exposes an accent setting and three updater preferences outside those eight schema rows. This inventory follows the React Native screens, their callers, and the editor WebView. The palette JSON at the end contains every variant and all four accent sets. [App router][app] · [Settings schema][schema] · [Palette source][palette]

## 1. App shell and navigation

| Surface                     | Entry, actions, and states                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Navigation stack            | The app mounts only the top screen. Pushing History, an image, or another screen unmounts the editor. `push`, `pop`, `replace`, and `reset` all consult asynchronous leave guards. Android Back first offers the event to temporary handlers in reverse registration order, then runs the leave guard, then pops. At a single non-Home root it resets to Home. At the Home root it yields to Android. An explicit `nav.pop()` at a single-screen root does nothing. [Navigation][nav]                                                                                                                                         |
| Bottom navigation           | Visible on `home`, `search`, and `today` only. The labels are **Spaces**, **Search**, **Today**. Selecting a different tab resets the stack. Tapping the current tab does nothing. Long-pressing Spaces resets to Home. The actual drawer openers are Home’s menu button and space title. Bar height is 56 dp plus the bottom inset. Other screens get bottom safe-area padding. [App router][app]                                                                                                                                                                                                                            |
| `starting`                  | Cold start, engine restart, or account erase. Shows a spinner and **Starting PeerNotes…**. Starts the engine, loads the remembered space, verifies the space list, then reads the account. An unfinished restore opens Onboarding at `waiting`. An empty display name with no onboarded marker opens Welcome. Otherwise it opens Home. Failure shows **PeerNotes couldn't start its sync engine.** or **PeerNotes couldn't restart its sync engine.**, diagnostic text, **Restart**, and **Copy error**. An unhealthy-engine banner has its own **Restart**. Restart is guarded while running. [Starting screen][screens]     |
| Engine failure over the app | A blocking surface replaces interaction when the running engine stops responding. It says **PeerNotes' sync engine stopped responding. Your saved notes are safe.** and offers **Restart**, a restarting state, and another attempt after failure. Successful restart returns to Home. Local logout and remote erase send the app through `starting` again. An unrecognised route renders `Unknown route: <name>`. [App router][app]                                                                                                                                                                                          |
| Background and foreground   | Going to the background flushes pending editor work before the engine may suspend. Network and foreground changes update the engine. Android background syncing uses a foreground service, a notification explaining that notes are syncing, and a **Pause** action. Notification permission and service-start failure affect whether background sync can actually stay enabled. [App lifecycle][app] · [Mobile settings implementation][mobile-settings]                                                                                                                                                                     |
| External entry              | Android launcher shortcuts **New note** and **Today**. Incoming `peernotes://new`, `peernotes://today`, `peernotes://share?text=…`, and `peernotes://link?c=12345678`. Android plain-text sharing feeds the share handler, capped at 20,000 characters by the native entry. Links wait until startup/onboarding has cleared. Malformed links and duplicate delivery are ignored. A link code **prefills Join a space** and waits for a tap. A QR scan starts the appropriate join immediately. [Deep-link handling][deeplinks]                                                                                                |
| External note creation      | New/share prefer writable Personal, then the first writable space. Folder preference is a top-level Inbox, another top-level folder, another live folder, then a newly created Inbox. New opens an empty **Untitled** note. Share first asks **Save shared text?** with the first 120 characters and an ellipsis if truncated, **Cancel**, and **Save**. The first nonblank line supplies up to 60 title characters, with **Shared note** as fallback. The received text becomes the body. The Today shortcut opens the daily note directly. Shortcut failures have no separate error screen. [Deep-link handling][deeplinks] |

### Spaces, folders, notes, search, and Today

| Route or surface                                | Purpose, data, entry points, and actions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Empty, loading, error, and permission states                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `home` · **Spaces tab**                         | Opens after startup, onboarding, joining, or tab selection. Shows the remembered space if still present, otherwise Personal, then the first available space. The header has **Open menu**, the active space name, and **Search**. Lists every live note in **Pinned** then **Recent**, newest first within each group, without duplicating pinned notes. Pull to refresh. Tap a note to edit. The list header can contain the update card, required-update action, and recovery-phrase reminder.                                                                                                              | Initial spinner. Empty groups disappear. A space with zero notes shows **No notes yet. Tap + to write one.** With no space the list is blank and creation is disabled. Failed refresh can leave stale data. Note-row mutations respect `writable`. The Home FAB checks for a space and an in-flight creation, so a read-only space can still offer creation and then report the backend error.                                                                      |
| **Drawer**                                      | Opens from either Home header opener. A 280 dp left drawer shows the person’s display name or **PeerNotes**, **Spaces**, **New space**, **Join a space**, **Folders**, and **Account** with **Profile** and **Settings**. Tapping a space selects and remembers it, then closes the drawer. Personal sorts first, then names alphabetically. Folders flatten the live hierarchy, indenting 16 dp per depth. Tap a folder to open its notes. Close via chevron, scrim, or Back.                                                                                                                                | **No folders in this space.** Personal has no long-press management actions. Long-press a shared space for **Share & members**, plus **Delete space** for its owner or **Leave space** for another identified account, and **Cancel**. Before identity is available only the sharing action is available besides Cancel.                                                                                                                                            |
| **Leave / Delete space**                        | Used by Drawer and Members. **Leave space** asks whether to remove the named space from this device and offers **Cancel / Leave**. The owner’s **Delete space** modal explains that everyone loses the space. Type the space name, or `delete` if the name is empty. Matching trims and ignores case. **Cancel / Delete**, with Delete disabled until it matches. Opening the modal clears the previous input.                                                                                                                                                                                                | Successful removal updates the list or returns Home. If completion needs a peer, **Space removed** explains that the space is gone from this device’s list and will finish when another device is online. Leave/delete failures show mapped alerts. These confirmations are independent of the note-delete setting.                                                                                                                                                 |
| **FAB / FabMenu**                               | Home and Folder Notes. Tap the 56 dp FAB for a blank **Untitled** note. Long-press for **New note** or **Quick checklist**. The latter creates **Checklist** with body `- [ ] ` and opens it. Tap outside or press Back to close the menu. Inside a folder, create there. From an all-notes context, use a live folder or create **Notes**.                                                                                                                                                                                                                                                                   | Creation is guarded against repeat taps. Failed creation raises an alert. Folder Notes removes creation controls once it resolves the space as read-only. The Home difference is described above.                                                                                                                                                                                                                                                                   |
| **NoteRow**                                     | Home and Folder Notes. Title or **Untitled**, pin icon, relative edit time, and a one-line excerpt from the first cleaned, nonblank Markdown line different from the title. Home can also show the folder and a remote-writer dot. The dot requires a known local writer, a different `updatedBy`, and a matching colour key. Folder Notes supplies neither the folder caption nor the writer dot. Tap opens Editor. Writable rows swipe right for **Pin / Unpin**, left for **Delete**, or long-press for **Pin / Unpin**, **Move**, **Delete**, **Cancel**. Swipe commits beyond 72 dp and clamps at 96 dp. | Excerpt waits on a cached body lookup. It can be blank before resolution or on failure, and says **No text yet** for a successfully loaded empty excerpt. Move lists other live folders, with **Cancel** and **No other folder in this space.** List deletion follows the confirmation setting, then shows **“〈name〉” deleted** and **Undo** for five seconds. Undo applies to the most recent deletion and its originating space. Mutation failures have alerts. |
| `spaces` · **Spaces**                           | Standalone space directory. Registered without a normal navigation caller in this checkout. Personal-first alphabetical list with person/group icons, name, and `Personal` or `Shared` plus role or `Read-only`. Tap a space for `folders`. Header **+** and empty-state **+ New space** open `createSpace`. Pull to refresh.                                                                                                                                                                                                                                                                                 | Refresh indicator, **No spaces yet.**, retained previous list on fetch failure. This screen and the **Spaces** tab have different contents.                                                                                                                                                                                                                                                                                                                         |
| `createSpace` · **New space**                   | From the Drawer or standalone Spaces directory. Autofocused **Space name**, maximum 80 characters, **Cancel**, **Create**. Creates a shared space from the trimmed name, remembers its ID, and pops.                                                                                                                                                                                                                                                                                                                                                                                                          | Create disabled for a blank name or while submitting. Failure stays on the form with an inline message.                                                                                                                                                                                                                                                                                                                                                             |
| `folders`                                       | From a row in standalone Spaces. Back, space name or **Space**, hierarchical folder rows, pull to refresh, writable header **+** and empty-state **+ New folder**. Tap a folder for `folderNotes`. Writable, non-viewer long-press actions are **Rename**, **Move**, **Delete**, **Cancel**. Move offers **Top level** and live folders excluding the folder itself and descendants. Delete confirms deletion of the folder, subfolders, and notes, with **Cancel / Delete**, then five-second **Undo**.                                                                                                      | **No folders yet.** Refresh can retain the previous tree. A vanished space returns Home. Management is gated by permission. The renderer contains an **All notes** row, but the current row builder emits only folders. The Drawer goes straight to `folderNotes`, bypassing this management screen.                                                                                                                                                                |
| `createFolder` · **New folder / Rename folder** | From `folders`. `spaceId` is required for submission. Supplying `folderId` and `name` selects rename. One **Folder name** input, **Cancel**, and **Create** or **Save**. New folders start at the top level. Trimmed names must be 1–200 characters and exclude `/`, `\`, `:`, `*`, `?`, `"`, `<`, `>`, `\|`, C0 control characters, and DEL.                                                                                                                                                                                                                                                                 | Initially assumes no write permission. A writable, non-viewer space enables editing. Otherwise shows **You can view this space but not change it**. Validation is inline, submission disables during work, and errors such as a duplicate name retain the draft.                                                                                                                                                                                                    |
| `folderNotes`                                   | From a Drawer folder or `folders`. Back, folder title or **All notes**, optional **in 〈space〉** subtitle. A missing/null folder ID means all live notes in that space. Pinned notes sort first, then newest edit. Tap to edit, pull to refresh, use NoteRow actions, **+ New note**, FAB, or FabMenu.                                                                                                                                                                                                                                                                                                       | **No notes in this folder yet.** or **No notes in this space yet.** The list can render its empty component while refreshing. Write permission initially defaults true, then resolves. A permission fetch failure disables mutations. A vanished space returns Home. Move, creation, deletion, restore, and pin failures have feedback.                                                                                                                             |
| `search` · **Search**                           | From the bottom tab or Home search icon. **Search notes** field and **×** clear. Searches titles and contents across all spaces after 350 ms. Queries Personal first, fetches individual notes, drops deleted results, merges results newest first. A row shows title or **Untitled**, relative edit time, and space name. Tap opens Editor. The query survives a pushed screen within the app session. A fresh search autofocuses.                                                                                                                                                                           | Empty query shows **Search across every space — note titles and contents.** Searching shows activity. No matches shows **No notes contain "〈query〉".** An inaccessible space or vanished note is skipped, and a failure to load spaces can look like zero results.                                                                                                                                                                                                |
| `today` · **Today**                             | From the bottom tab. Back, calendar icon, local `YYYY-MM-DD`, **Open (or create) your daily note.**, and **Open today’s note**. Opens or creates that date’s note and pushes Editor. Chooses writable Personal, first writable space, then the first space as a final fallback.                                                                                                                                                                                                                                                                                                                               | Disabled while resolving a space, spinner during open, **No space available.** when none resolves, and **Couldn’t open today’s note** on failure. The header Back calls `pop`, so it has no effect when Today is the sole tab root.                                                                                                                                                                                                                                 |

The list, folder, drawer, and menu behaviours above come from the screen implementations and shared row components. In particular, a redesign that only reproduces the Home drawer would omit folder creation, rename, reparenting, subtree deletion, and folder undo. [Mobile screens][screens] · [Drawer and note components][components] · [Deep-link handling][deeplinks]

### Editor, note information, versions, and images

| Route or surface                          | Purpose, actions, and states                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `editor`                                  | Opened from Home, Folder Notes, Search, Today, new/share shortcuts, a linked note, or a revision copy. Takes `spaceId`, `noteId`, and optional one-based `scrollTo`. Header **‹ Back**, editable native **Title**, **Read / Edit** toggle, **About this note**, and **More note actions**. An empty **Untitled** note selects its title for typing. The title remains editable in Reading when the space is writable. The overflow offers writable **Pin / Unpin** and **Duplicate**, and **Version history** for everyone. Duplicate saves first, creates `〈name〉 copy` in the same folder, and confirms **Duplicated**. Tap outside, **Close menu**, or Back dismisses the menu.                                                                                                                                                                                                                                       |
| Editor loading and saving                 | Initial spinner. Failed note lookup shows **This note is no longer available. / Go back**. Missing IDs can leave the screen waiting. An empty body is a valid document. The read-only banner says **This space is read-only on this device.** Local title changes save on blur or flush. Yjs body updates are sent in order, failed updates remain pending, and remote updates and presence arrive over the bridge. The footer displays **Editing…**, **Saving…**, **Saved on this device**, or **Not saved — Retry**, plus edited time. On error there is a message and a **Retry saving** target. A failed leave offers **Stay / Discard / Retry**. These guards also matter for image, history, and linked-note navigation.                                                                                                                                                                                             |
| **NoteSheet**                             | Editor’s **About this note** dismisses the keyboard, flushes pending edits, and opens the right-hand panel. Width is 88% of the window up to 360 dp. Slide-in/out is 220 ms. Close with panel **‹ Back**, the **Close note info** scrim, Android Back, or a right swipe over one quarter of panel width or velocity above 0.5. Back priority is sheet, then editor menu, then leaving the note.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `noteInfo` · **About this note**          | Standalone registered version of the same panel, without a normal navigation caller. Both versions have **Outline / Links / History / Info**, with nonzero counts on the first three. The default-tab helper prefers Outline, Links, History, then Info. The component initialises its tab before asynchronous lists arrive, so an ordinary fresh mount generally starts on Info. Sheet heading taps close and jump in place. Standalone heading taps replace the route with Editor and `scrollTo`. Linked notes push from the sheet and replace from the standalone screen.                                                                                                                                                                                                                                                                                                                                               |
| **Outline**                               | Lists nonempty ATX headings H1–H6 in document order outside fenced code, indented by level. Tap to jump to its one-based source line. **No headings yet.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Links**                                 | **Linked notes** shows unique outbound wikilink targets, including embeds, and alphabetical inbound backlinks with excerpts. `→` and `←` distinguish direction. Tapping either resolves the title case-insensitively in the current space. A missing title can create a note in the current note’s folder, another live folder, or a new **Notes** folder. **Photos and files** lists referenced attachment hashes with image/file icon and name, falling back to **Unknown**. Tap an image for Image Viewer or a file for the system share/open sheet. Long-press **Open**, writable **Remove from note**, or **Cancel**. Removal currently matches a Markdown _image embed_ by hash. An ordinary file link can yield **Nothing to remove**. Attachment count does not contribute to the Links tab badge. Empty state is **No links or attachments.**                                                                     |
| **History tab**                           | Up to ten newest versions, a device-colour dot, timestamp, and device name or **Unknown device**. Tap for Revision. **See all** opens History. Empty state is **No history yet.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Info tab and persistent panel actions** | **Folder** shows a hierarchy path or **Top level** and opens Move when writable. **Created** uses the earliest retained revision, falling back to the note’s update timestamp. **Edited** uses the latest revision, then note update time. **Device** uses latest revision device name, then `updatedBy`, then a dash. **Words** is a Markdown-aware count. **Shared with** appears for a non-Personal space with nonremoved people, showing names, device-colour dots, `(you)` as applicable, and **Share & members**. Bottom actions on every tab are **Share** native text, **Move** to another folder, **Export** `.md`, and **Delete**. Share and Export include title, blank line, and body. Move has destination rows, **No other folders.**, and **Cancel**. Move/Delete disable when read-only. Delete always confirms because this surface has no Undo. Successful deletion dismisses the relevant note surface. |
| Panel data states                         | Metadata can initially show dashes, zero, or empty sections while loading. Note/metadata failure shows an inline message. Independent backlink, attachment, member, or history failures can leave those sections stale. Relevant note, space, and space-list events trigger a debounced 750 ms refresh, with a 10-second fallback. Action failures have specific open-file, remove, move, share, export, or delete alerts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `history` · **History**                   | From editor overflow or panel **See all**. Back, newest-first versions with relative timestamp and optional device. Labels are **Auto**, **Restore**, a named label or **Saved version**, and an AI label or **AI**. Tap opens `revision`. Writable users have **Save version**, opening an optional 80-character **Name (optional)** field with **Cancel / Save**. Spinner on initial empty load. Empty copy is **No earlier versions yet. PeerNotes saves one automatically when you pause for 10 minutes.** Load/save failures alert.                                                                                                                                                                                                                                                                                                                                                                                   |
| `revision` · **Version**                  | From a history row in either surface. Takes space, note, and version IDs. Back, kind/label, formatted timestamp, optional device, and selectable snapshot text. A named/AI version with no label can have a blank heading here. Writable actions are **Restore this version** and **Copy as new note**. **Restore this version? / Cancel / Restore** explains that current text is saved to history first. Restore pops twice. Copy opens the newly created note. Initial spinner, busy controls, inline errors, and **That item no longer exists.** when unavailable. The view shows one snapshot, with no diff or AI approval controls.                                                                                                                                                                                                                                                                                  |
| `imageViewer`                             | From an inline attachment image or Note Info. Takes `spaceId` and `hash`. Hidden status bar, contained image, native scroll view configured for 1×–4× pinch, and **Close image viewer**. Header and central activity indicators while fetching. Error text distinguishes **Image reference is missing.**, **This attachment is not an image.**, and **This image could not be loaded.** Long-press opens **Image / Close** and, when writable, **Remove from note**. In this viewer that action displays **Not supported yet** and tells the user to remove the reference manually. The editor and Note Info have separate removal implementations.                                                                                                                                                                                                                                                                        |

[Editor host][editor] · [Note information panel and data][info] · [Mobile screens][screens] · [Shared editor implementation][editor-package]

### Onboarding, identity, recovery, and logout

`onboarding` is one route with **eight distinct screens**. Startup can enter either Welcome or Waiting. The account UI uses scrollable forms, labelled fields, notices, disabled states, and primary buttons that replace their text with an activity indicator while busy. [Onboarding][onboarding] · [Shared account UI and phrase fields][account]

| Onboarding step | Fields, actions, and states                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `welcome`       | **PeerNotes / Notes that stay yours**. **Create account** or **I already use PeerNotes**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `create`        | **Your name** and **Name this device**, each up to 60 characters. The device suggestion follows the name until edited. Android defaults to **My Phone** or **〈name〉's Phone**. Other platforms use **Device**. **Continue** requires a nonblank person name. Empty device name uses the default. Back, busy state, inline failure. Success creates the recovery phrase.                                                                                                                                                                                                   |
| `phrase`        | **Save your recovery phrase**, warning about access to notes, 24 numbered words. **I've written it down** opens verification. **Skip for now** clears the displayed words and shows the nondismissible **You can save it later / OK** alert, then Home.                                                                                                                                                                                                                                                                                                                     |
| `verify`        | **Check your phrase**, 24 inputs, **Check phrase**, **Show the words again**, and Back to the words. Check enables once all 24 entries are recognised English BIP39 words. An invalid indexed word is highlighted. A valid-word sequence that fails verification has a separate message. Success clears the words and opens Home.                                                                                                                                                                                                                                           |
| `existing`      | **I already use PeerNotes**. **Scan QR code**, **Enter 8-digit code**, **Enter recovery phrase**, or **Restore from recovery file**. Back returns to Welcome. The first two choices are for adding this device to the person’s account.                                                                                                                                                                                                                                                                                                                                     |
| `enterPhrase`   | **Enter recovery phrase**, 24 inputs, device name, **Restore**, Back. Restore enables for a complete phrase. Shows validation or backend failure inline. Success clears input and enters Waiting.                                                                                                                                                                                                                                                                                                                                                                           |
| `enterFile`     | **Restore from recovery file**, **Choose file / Choose another file**, chosen filename, secure **Password**, device name, **Restore**, Back. The password field enables after file selection. Restore requires file and password. Cancelled picker is silent. Rejects a reported size over 16,384 bytes, invalid JSON, or a different file kind with **That is not a PeerNotes recovery file.** Wrong password/damaged file and newer file version have distinct errors. The picker’s cache copy is deleted after reading.                                                  |
| `waiting`       | **Your account**. Spinner and **Looking for your other devices…** with instructions to open a peer. After 30 seconds, offline notice, **Keep waiting**, and **Start fresh on this device**. Keep waiting hides that button. Start fresh cancels the restore and returns to Welcome. `restoring` shows **Downloading your notes…** and asks the user to keep the app open. `interrupted` shows **Restore interrupted / Enter recovery phrase again**. `ready` goes Home. Polls every 1.5 seconds and listens for changes. Back is guarded on the non-dismissible/busy steps. |

**Phrase entry and display.** Each displayed word is nonselectable and individually announced as `Word N: word`. Entry has 24 numbered fields, up to six prefix suggestions, Next/Done, automatic advancement, and whole-phrase paste into any field. Partial paste fills from the current field. Whitespace, commas, and semicolons split words. Autocorrection, spelling suggestions from the keyboard, and auto-capitalisation are off. Wrong words get field-level feedback. Onboarding blocks screen capture on the display and verification steps. Its restore-entry step has a different capture policy. [Phrase widgets and device authentication][account] · [Onboarding][onboarding]

| Route                                  | Entry, data, actions, and states                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profile` · **Profile**                | From Drawer or Settings. Back. **Your name** or **Add your name**, **Change**, editable 60-character field, **Save** or keyboard Done. Android Back exits editing. A save failure retains the draft and displays an alert-role message. **Your devices** shows device names/icons, **This device** and last-seen status. **Sync** shows each space and status. `solo` reads **No other device online**, with dedicated labels for **Syncing…**, **Offline**, **Paused**, **Error**, and **Update required**. Other states display their state string. Required updates get an action. **Recovery phrase** shows **Saved / Not saved**, with **Save recovery phrase** going to Settings. Empty device/sync sections use spinners until an error. Account errors display. A sync fetch error can leave the section blank or stale. |
| `devices` · **Your account & devices** | From Settings **Rename or remove a device**. Back, device name, last-seen text, optional **Version 〈version〉**, optional **Update needed**, local **This device** badge. Tap a name to rename inline, up to 60 characters, commit by Done/blur. **Add a device** opens `linkDevice`. A remote device has **Remove device**, then **Cancel**, **Remove only**, **Remove and erase**. The warning explains that erase happens only if that device reconnects with PeerNotes running. Refreshes account status every five seconds and listens for changes. Empty pending list spins, errors display, and rename/removal failures alert.                                                                                                                                                                                           |
| Shared device presentation             | Unnamed fallback is **Unnamed device · 〈first four ID characters〉**. Last-seen choices are **This device**, **Online now**, **Not seen yet**, **Last seen just now**, or elapsed minutes, hours, days. Settings uses desktop/monitor, server, or phone icons, with phone as the unknown fallback. Profile separately chooses phone for iOS/Android and monitor otherwise.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `phrase` · **Recovery phrase**         | From Settings account row or reminder. **Before you look** explains the risk, then **Show my recovery phrase**, **Create recovery file instead**, **Cancel**. Viewing and file creation use device authentication. A device without an available/enrolled screen lock gets **No screen lock on this device / Cancel / Show anyway**. If it lacks the account key, the screen explains using the first device or saved recovery material and offers **Back**. Show presents the 24 words and **Done**, plus **I've written it down** if unverified. Verify offers **Check phrase / Show the words again**, word errors, a saved-success notice, and **Done**. Sensitive display/verification blocks capture. Inactivity hides the secret and invalidates a late async result.                                                     |
| Recovery file branch                   | **Create recovery file**, explanation, password-loss warning, secure **Password** and **Type it again** fields. **Create and share file** requires matching passwords and at least ten NFKC-normalised code points. It shares `PeerNotes recovery YYYY-MM-DD.peernotes-recovery`, removes the temporary file, and shows **Recovery file created. Keep the file and its password in different places. / Done**. Validation, authentication cancellation, busy, and creation/share error states are distinct. The file restores the account credential. Notes still download from another device.                                                                                                                                                                                                                                  |
| `logout` · **Log out of this device**  | From Settings account section. Explains erasure of the phone’s notes, spaces, and keys. **Back / Cancel / Log out and erase**. Local authentication gates erasure. Working state **Telling your other devices and erasing this phone…**, then **Erased. Restarting…**. If no peer receives the message, explains that peers may still list the phone and offers **Erase anyway**. Last-device state **Log out of your only device** shows recovery phrase saved/not saved and requires typing `erase`, trimmed and case-insensitive, to enable **Erase**. Busy disables cancellation. Failure returns to confirmation with an error.                                                                                                                                                                                             |

[Account screens][screens] · [Shared account UI][account] · [Account section][account-section]

### Linking a device, sharing a space, and joining

| Route or surface                 | Entry, actions, and states                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `linkDevice` · **Add a device**  | From Settings or Devices. Automatically creates an **own-device** code. **‹ Back** cancels an outstanding code. Pending **Creating a code…** spinner. Creation failure has inline error and **Retry**. Active shows a 240 dp branded QR, grouped eight-digit code, **Expires in m:ss**, **Copy**, and temporary **Copied** confirmation. Instructions explain keeping the screen open, using **I already use PeerNotes** on the other device, and protecting the code. End states distinguish **Device linked ✓ / Done**, expiry, background cancellation, and too many attempts. The latter three offer **New code**.                                                                                                                                                                                                                                                                                                       |
| `join` · **Enter 8-digit code**  | From existing-account onboarding or scanner manual fallback. Grouped input `1234 5678`, editable device name up to 60 characters, **Add this device**, Back. Requires eight digits and a nonblank device name. Submitting shows **Looking for the device showing this code…**, engine progress, spinner, and instructions to approve on the other device. Busy blocks Back and has no cancel action. Five-minute request timeout. Failure restores the form with a mapped error. Success marks onboarding complete and resets Home.                                                                                                                                                                                                                                                                                                                                                                                          |
| `joinSpace` · **Join a space**   | From Drawer or an external code link. Optional `code` prefills the grouped eight-digit field. **Join space**, **Scan QR code**, Back. Requires eight digits. Shows **Waiting for approval…**, progress text, and **Cancel**. Cancel or hardware Back while waiting cancels the outstanding request and returns to the form. A deliberate cancellation suppresses the error message. Success resets Home, without explicitly selecting the newly joined space.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `scanQr` · **Scan QR code**      | From Onboarding for account linking, or Join a space for membership. Requests camera permission on this screen. Unresolved permission shows the header. Denial shows **Camera access needed**, **Allow camera** when the OS permits another ask, otherwise **Open settings**, and **Enter code instead**. Manual entry pops to Join a space or replaces the route with account Join. Camera view shows a pointing hint. Invalid QR shows **That isn't a PeerNotes code.** Camera startup failure has separate copy. A valid QR starts joining automatically. Account scans use the default device name. Busy account scans block Back. Space scans show **Waiting for approval… / Cancel**. Failure re-enables scanning.                                                                                                                                                                                                     |
| `members` · **Share & members**  | From long-pressing a shared space or Note Info **Share & members**. Back, space name, role explanations, **People in this space**, active people, person name or **Unnamed person · 〈first four ID characters〉**, **You**, owner/role, and active device count. Shared-space admins get inline InviteCode. Owner has full access and is protected. Admin can invite, change roles, and remove. Editor can edit notes/folders. Viewer can read. Eligible person rows offer **Admin / Editor / Viewer** and, for someone else, **Remove**. Only the owner can manage another admin. An admin can change their own role. Remove confirms that already-downloaded notes remain. Nonowner **Leave space**, owner **Delete space**. Busy locks management. Spinner, inline load/role/removal errors, and **Nobody has joined this space yet.**                                                                                   |
| `invite` / inline **InviteCode** | Registered as a standalone component without a normal route caller or standalone navigation header. Its ordinary home is inside Members. **Role for new invites** radios default to **Editor**. Choices are **Admin** (“Invite people, change roles, remove people.”), **Editor** (“Edit notes and folders.”), **Viewer** (“Read only.”). Initial **Create code** is explicit. Pending **Creating a code…**. Active shows a 220 dp QR, selectable code, once-only countdown, **Copy code / Share code / Cancel code**, and approval instructions. Role choices lock until cancellation/expiry. Share includes the space name and code. End state **This code is no longer active. / New code**. Choosing a different role after expiry can generate a new code. **Active invites (N)** lists role, local expiry, and **Revoke** per invite. Empty **No active invites.** Errors are inline. Unmount cancels the hosted code. |
| Global **LinkApprovalPrompt**    | Incoming requests queue while the app is past Starting. Duplicate IDs are ignored and ended requests disappear. Own-device prompt **Add this device to your account?** identifies the device and explicitly asks the user to check ownership. Space prompt **Let someone join?** identifies person, device, space, and requested role, with **Someone**, **Unnamed device**, and **a shared space** fallbacks. **Allow / Deny**, disabled while replying. System modal dismissal denies. A failure raises **Couldn’t answer the request**, then advances the queue. No pending request produces no overlay.                                                                                                                                                                                                                                                                                                                  |

Both QR displays keep dark modules `#15191F` on `#FFFFFF` in every theme, use error correction **H**, and embed the PeerNotes mark. Logo width is 22% of QR width, white padding is 12% of logo width, rounded to pixels. The payload is `peernotes://link?c=` plus eight digits. Account and space codes share the visual format, while their entry flows and wrong-code-type errors are distinct. [Sharing screens][screens] · [QR style][qr] · [Mobile tests][mobile-tests]

## 2. Settings

`settings` opens from the Drawer, the Home recovery reminder, Profile’s recovery action, or an update-required action. The order is **Search settings → Profile → Your account & devices → Updates → Appearance → Editor → Devices & sync → Privacy**. There is one scrolling page. Search is the pinned first child. Header Back pops. Hardware Back clears a nonempty search first. [Settings screen][settings] · [Account section][account-section]

### Every schema setting with `platforms` containing `mobile`

The label and description columns reproduce the schema strings. “Scope” is the schema declaration. The mobile settings layer reads/writes device-local `settings.json` and dispatches appliers and subscribers. The screen itself does not perform cross-device synchronisation of the entries marked `synced`. [Settings schema][schema] · [Mobile persistence and appliers][mobile-settings]

| Key                     | Type and default | Category       | Label                          | Description                                                                                            | Control and scope                                                                   |
| ----------------------- | ---------------- | -------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `appearance.theme`      | enum, `default`  | Appearance     | Theme                          | Colours for the whole app.                                                                             | `cards`, synced. Thirteen family IDs in the palette below.                          |
| `appearance.mode`       | enum, `system`   | Appearance     | Mode                           | Light, dark, or follow the system.                                                                     | `segmented`, synced. `system` **Match system**, `light` **Light**, `dark` **Dark**. |
| `editor.spellCheck`     | boolean, `true`  | Editor         | Spell check                    | Underline misspelled words while you type.                                                             | `toggle`, synced. Applies to the WebView and native title input.                    |
| `editor.showCursors`    | boolean, `true`  | Editor         | Show other people's cursors    | Show live cursors and selections for other people editing this note.                                   | `toggle`, device.                                                                   |
| `editor.originalImages` | boolean, `false` | Editor         | Keep original image quality    | Don’t shrink large photos when adding them.                                                            | `toggle`, synced.                                                                   |
| `notes.confirmDelete`   | boolean, `true`  | Editor         | Confirm before deleting notes  | Ask for confirmation before a note is deleted. Turn off to delete without asking (Undo still appears). | `toggle`, synced. List deletion honours it. Note Info always confirms.              |
| `sync.backgroundSync`   | boolean, `true`  | Devices & sync | Keep syncing in the background | Keep syncing while the app is closed.                                                                  | `toggle`, device. Effective state depends on the background service.                |
| `privacy.webImages`     | boolean, `false` | Privacy        | Show images from web links     | Off by default: loading a web image tells its website that you opened the note.                        | `toggle`, device. Reconfigures the open editor.                                     |

### Additional controls and sections actually rendered on mobile

| Section                    | Contents and behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Appearance accent**      | `appearance.accent` is a schema **enum**, default `teal`, `dots`, scope `synced`, schema platforms `['desktop']`. Mobile explicitly renders it anyway. Label **Accent colour**, description **Used for buttons, links and highlights.** Four dots, **Teal / Iris / Plum / Graphite**, accessible as `Select 〈id〉 accent`. Clay resolves all four dots to its owned terracotta. Theme cards scroll horizontally and use a miniature light preview where available, dark otherwise, with the current user accent. Cards and segmented modes stack below their label/description. Boolean switches sit beside the text.                                                                                                                                                                                                                                                                                |
| **Profile**                | Single navigable row **Profile / Name, devices, sync status**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Your account & devices** | Appears after account status loads. Unsaved-phrase reminder **Your notes can't be recovered without a recovery phrase.** has exactly one **Save it now**, opening `phrase`. Home’s version instead opens Settings and adds **Not now**, which hides that mounted reminder. Account name shows **Add your name** when empty, **Change**, 60-character draft, **Save / Cancel** and keyboard Done. Linked-device rows show kind icon, name and last seen. **Rename or remove a device**, **Add a device**, **View recovery phrase** with **Not on this device / Saved / Not saved yet**, and **Log out of this device**. A keyholding device also shows **Remove the account key from this device**, explains continued sync and loss of recovery-material creation, and asks **Cancel / Remove key**. Completion and last-key failure have feedback. The section returns no UI before status resolves. |
| **Updates**                | **Installed version** from Expo config, `0.1.0` in this checkout, fallback `0.0.0`. In-app updater enables on Android when `extra.updater !== false`. Other builds show **Updates are managed by your app store.** Enabled controls are `updates.channel`, enum `stable` default or `beta`, **Channel / Stable / Beta** radios and beta testing explanation. `updates.autoCheck`, boolean `true`, **Check for updates automatically**. `updates.mobileData`, boolean `false`, **Download over mobile data**. `updates.lastCheck` supplies read-only **Last checked**, initially **Never**, then a local timestamp. These are local updater preferences outside the shared mobile schema.                                                                                                                                                                                                              |
| Update actions and status  | **Check for updates**, **Download** when a candidate exists, **Install** when verified. Checking/downloading locks channel and check. Status can be empty, **Checking…**, **You're up to date**, an available version with Wi-Fi/mobile-data guidance, **Downloading… N%**, **Update ready**, **The update could not be verified**, or **Couldn't check or download the update. Try again when you're online.** Automatic checks run on eligible launch/foreground and at six-hour intervals while active. Download policy reevaluates on network changes. Only a verified APK becomes installable. First installer guidance **Allow PeerNotes to install updates / Cancel / Open settings** tells the user to return and tap Install again. Settings/installer failures have retry guidance.                                                                                                         |
| Update UI elsewhere        | Home’s verified **Update ready — version 〈version〉** card offers **Install**, **Later** (until next app start), and **What's new** (release page). **Update to keep syncing this space** appears on Home for the selected space and on Profile for affected spaces. It installs a ready update or opens Settings and checks when eligible. Devices can independently show **Version** and **Update needed**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Search, Reset, empty state | Schema rows match case-insensitive label, description, or category. Profile, Account, and Updates have their own keyword matching. Each category’s **Reset** restores only the currently visible schema entries in that category. It excludes the custom accent and updater controls. Empty copy **No settings match “〈query〉”.** Two implementation edges matter: searching `accent` alone can remove the parent Appearance section, and `profile` can show both the Profile row and the empty-result message. Defaults render before stored values resolve. There is no page-wide loading/error view.                                                                                                                                                                                                                                                                                             |
| AI and backup              | **Zero mobile Settings rows** for an AI provider, model, API key, MCP/access, Git repository, Git credentials, backup schedule, manual backup, or Git-backup status. AI-labelled history entries do render. The recovery file flow above is present. The backup guide says Android shows backup status, but this checkout’s Settings and AccountSection do not render it. The schema’s desktop-only text size, writing font, line width, default editing view, toolbar, spelling languages, and start-at-login controls are also absent from the mobile page.                                                                                                                                                                                                                                                                                                                                         |

[Settings rendering and filtering][settings] · [Account section][account-section] · [Updater screens and store][updates] · [Backup guide][backup]

## 3. Editor capabilities on mobile

### Modes and commands

- **Live** is the default. CodeMirror edits Markdown backed by Yjs. Live preview decorates content away from the caret and exposes source when editing it. **Reading** renders the document. The native book/pencil button switches between these two and remembers the choice per note for the session. The shared editor supports **Source**, but the mobile host exposes no Source, focus-mode, or `Aa` picker. Read-only space permissions apply independently of the view. Presence labels use `person (device)` when both names exist. [Editor host][editor] · [Editor package][editor-package]
- **KeyboardBar** appears when the space is writable and the keyboard or plus panel is open. Height 48 dp, buttons 44 dp. Contexts below are in priority order. **Hide keyboard** dismisses the keyboard and blurs the editor. **Undo (long-press for redo)** sends redo on long-press, gives light haptic feedback and an Android **Redo** toast. The control disables when `canUndo` is false, even if `canRedo` is true. [Keyboard components][keyboard] · [Toolbar rules][toolbar]

| Keyboard context                   | Buttons in display order                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| In code                            | **Undo**, **Hide keyboard**                                                                                         |
| Text selected                      | **Bold**, **Italic**, **Highlight**, **Link**, **Strike**, **Hide keyboard**                                        |
| In a bullet, ordered, or task list | **Outdent**, **Indent**, **Checklist**, **Numbered list**, **Undo**, **Hide keyboard**                              |
| Ordinary prose                     | **More options** (`+`), **Checklist**, **Bullet list**, **Heading**, **Photo or file**, **Undo**, **Hide keyboard** |

- **Heading** cycles plain → H1 → H2 → H3 → plain. Explicit plus-panel levels set H1/H2/H3. List indent is two spaces. Outdent removes a level or strips the list marker at the outer level. **Photo or file** on the ordinary bar opens the image library. The arbitrary-file picker is a separate plus-panel action. [Formatting commands][commands] · [Editor host][editor]
- **PlusPanel** replaces the keyboard, uses the last keyboard height with a 260 dp minimum, and closes when the keyboard reappears. Four columns with 64 dp minimum cells. Up to four deduplicated, persisted **Recent** chips. Grid order is **Heading 1, Heading 2, Heading 3, Numbered list, Quote, Table, Divider, Code block, Callout, Today, Link note, Photo, Camera, File, Paste image**. Mobile always enables the Paste image item. **Today** inserts the date. **Link note** starts `[[` completion. [Keyboard components][keyboard]
- **Slash menu** opens on `/` at the start of text or following whitespace, outside code. Filters by command label, ID, and keywords. It has **Recent** and **Insert** groupings and up to six recents using best-effort WebView local storage. Mobile disables DOM storage, so this is distinct from native plus-panel recents. The 13 labels are **Heading 1, Heading 2, Heading 3, Bullet list, Numbered list, Checkbox, Table, Code block, Quote, Callout, Divider, Date, Image**. Table inserts two named columns and two blank body rows. Slash Callout inserts a note template with title and body. Plus-panel Callout starts `> [!note] `. **Image** inserts `![]()` rather than launching a picker. **Date** inserts local ISO date. Block commands handle line breaks, including the extra blank line a divider may need. [Slash menu][slash] · [Formatting commands][commands]

### Supported formats and interactions

| Format                          | Mobile behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text and lists                  | CommonMark plus GFM features. Paragraphs, H1–H6, bold, italic, strikethrough, inline code, `==highlight==`, horizontal rules, quotes, links/autolinks, fenced code, ordered/unordered/nested lists, and tasks. Live task checkboxes toggle Markdown state. Reading shows disabled checks. Line-start autoformat recognises `[] ` and `[ ] ` as tasks, `* ` as a bullet, and `1) ` as an ordered list. Pasting a single HTTP(S) URL over selected text wraps it as a link. Raw HTML is escaped in Reading. Fenced code uses syntax highlighting with plain-text fallback.                                                                                                                                                                                                   |
| Links, wikilinks, embeds, tags  | `[[Note]]`, `[[Note#heading]]`, `[[Note\|alias]]`, and `![[…]]`. Same-space title completion offers existing notes and a create-labelled completion for typed text. Completion inserts the reference. Following a missing target creates the note. The host resolves the note title before `#`, so the heading fragment does not navigate to that heading. Live link navigation supports the editor’s modifier-click behaviour, Reading supports ordinary taps, and Note Info supplies touchable link rows. External HTTP(S) asks **Open link / Cancel / Open**. Other schemes have no general external opener. Embeds render placeholders. Unicode `#tags` and `#nested/tags` are recognised, must contain a letter or underscore, and have no mobile tag-browser action. |
| Tables                          | GFM header/delimiter/body tables. Live supports cell editing, row/column grips and reordering, width dragging, **+ Row**, **+ Column**, **Full width / Fit to text**. Context controls include **Insert row above/below**, **Move row up/down**, **Insert column left/right**, **Move column left/right**, **Align left/center/right**, **Full width**, **Reset column widths** when set, **Delete row** for body rows, and **Delete column** when more than one remains. Availability follows position and row/column context. Tab/Shift-Tab, arrow, Enter/Escape navigation and horizontal overflow matter. Width/full-width metadata and Markdown alignment survive edits. Read-only tables render without editing controls.                                            |
| Callouts                        | `> [!type]` with optional title and fold marker. Live kinds are `note`, `tip`, `info`, `warning`, `danger`, `success`, `question`, `quote`. Aliases are `hint/important` → tip, `todo` → info, `caution/attention` → warning, `error/bug/failure/fail/missing` → danger, `check/done` → success, `faq/help` → question, `cite` → quote. Unknown types fall back to note styling in Live. Reading emits callout title/body and preserves `+`/`-` fold metadata.                                                                                                                                                                                                                                                                                                             |
| Mermaid, math, properties       | Fenced `mermaid` supports diagram rendering in Live and Reading, source at the caret, pending rendering, and source plus an error on invalid diagrams. Mermaid uses strict rendering and theme-sensitive caching. Reading supports KaTeX `$…$`, `$$…$$`, and math fences. Live retains formula source. YAML front matter gets a **Properties** summary/key count in Live and can be edited as source. Reading parses it separately and omits it from body HTML. Footnote references/definitions are preserved as literal text.                                                                                                                                                                                                                                             |
| Images and files                | **Photo** permits up to ten library images. **Camera** captures an image. **File** selects one document. Permission failures offer **Cancel / Open settings**. Cancelled pickers leave the note alone. Images can also arrive by WebView paste/drop or **Paste image** from the native clipboard. No clipboard image gives **No image on clipboard**. Stored references are `![alt](attachment:hash)` for images and `[name](attachment:hash)` for other files. Note Info opens ordinary files through the system sheet.                                                                                                                                                                                                                                                   |
| Image processing and visibility | Images with a long edge above 2,560 px are normally scaled to that edge, preserving aspect ratio. GIF and **Keep original image quality** bypass shrinking. The encoded upload still has a 25 MiB ceiling. Pending **Uploading…**, **Couldn't add image · Try again**, **Image too large (max 25 MB)**, and unresolved **Image not available yet** are separate states. Missing attachments retry. Remote web images default to a blocked placeholder until the Privacy switch is enabled. Local attachment images can open full screen.                                                                                                                                                                                                                                   |
| Inline image actions            | A roughly 600 ms long-press produces the native **Image** menu. The host defines **Copy**, **Share**, **Save to device**, **Resize** when the source position exists, **Reset size** when an explicit size exists, writable **Remove from note**, and **Cancel**. Share/save stage the image and use the system share sheet. Copy uses the image clipboard. **Android exposes only the first three** because the installed React Native `Alert.alert` implementation slices its button array to three. Consequently the resize/reset/remove handlers are implemented but inaccessible from this Android alert. Note Info remains a separate reachable removal path.                                                                                                        |

[Shared Markdown renderer][markdown] · [Live editor and table implementation][editor-package] · [Mobile editor host][editor] · [Installed Android alert implementation][android-alert]

## 4. Theme system and design tokens

**Resolution.** `appearance.theme` selects the family. `appearance.mode` is `system`, `light`, or `dark`. System follows the OS, resolving to light unless the OS reports dark. A request for a missing variant falls back to the variant the family has. `scheme` records the request after resolving System, while `variant` records the colours actually used. Dracula and OLED therefore still use dark colours when Light is requested. [Native theme provider][native-theme] · [Theme guide][themes-doc]

| Family ID       | Picker label  | Available variants          | Family’s declared default accent                                                     |
| --------------- | ------------- | --------------------------- | ------------------------------------------------------------------------------------ |
| `default`       | PeerNotes     | Light, dark                 | Teal                                                                                 |
| `clay`          | Clay          | Light, dark                 | Teal metadata. Both variants own a fixed terracotta accent. Serif family preference. |
| `paper`         | Paper         | Sepia light, dark           | Teal. Serif family preference.                                                       |
| `nord`          | Nord          | Light, dark                 | Iris                                                                                 |
| `catppuccin`    | Catppuccin    | Latte light, Mocha dark     | Plum                                                                                 |
| `rosepine`      | Rosé Pine     | Dawn light, Main dark       | Plum                                                                                 |
| `gruvbox`       | Gruvbox       | Light, dark                 | Teal                                                                                 |
| `solarized`     | Solarized     | Light, dark                 | Teal                                                                                 |
| `tokyonight`    | Tokyo Night   | Day light, Night dark       | Iris                                                                                 |
| `dracula`       | Dracula       | Dark only                   | Plum                                                                                 |
| `github`        | GitHub        | Light, dark                 | Iris                                                                                 |
| `oled`          | OLED black    | Dark only, true-black paper | Graphite                                                                             |
| `high-contrast` | High contrast | Light, dark                 | Teal                                                                                 |

**Accent application.** The shared resolver uses the family default if its caller omits the accent. The mobile provider explicitly passes the current user accent, initially **teal**. Thus a fresh mobile Nord uses teal even though Nord declares iris. The four interchangeable fields are `accent`, `accent-hover`, `on-accent`, and `selected`. Clay keeps its four owned values. High contrast light uses the strong `high-contrast` accent set. High contrast dark uses the standard bright dark set. Mobile picker previews use the current accent. This distinction is reflected in the JSON. [Palette resolver][palette] · [Native provider][native-theme] · [Picker][settings]

**Devices and native aliases.** Device identities have six slots in order `iris`, `moss`, `amber`, `rose`, `sky`, `plum`. All dark variants use the same device set. Gruvbox light and Tokyo Night light use deeper colours, and High contrast light has its own set. Note Info hashes an identifier into these slots. Home’s writer dot uses a direct key lookup. Native `bg` is `paper-2`; `bgElevated`, `card`, and `inputBg` use `paper`. `text`, `textMuted`, `textHint` map to the three inks. `border`/`borderStrong` map to the rules. `primary`, `primaryHover`, and `onPrimary` alias the accent roles. Sync `grey/blue/amber/green/red` maps to `ink-3/accent/warning/success/danger`. The WebView receives corresponding `--pn-*` variables. [Native theme provider][native-theme] · [Editor host][editor]

| Token group                                  | Values and implementation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared type                                  | CSS px `small 12.5`, `ui 14`, `body 17`, `h3 18`, `h2 21`, `h1 26`, `title 30`. Shared editor token **17 / 1.65**. H4–H6 **16**, heading weight **600**. Weights **400 / 500 / 600**. Tabular numbers enabled.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Native type                                  | dp `display 28`, `title 20`, `body 16`, `ui 14`, `small 12`. Weights `regular '400'`, `semibold '600'`. OS font scaling applies to native text. These are the five sizes tested for mobile screens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| WebView type                                 | The live CodeMirror theme actually sets prose to **16 px / 1.6**. Live H1–H6 use **2 / 1.6 / 1.35 / 1.15 / 1.05 / 1 em**, weights **700 / 700 / 600 / 600 / 600 / 600**. Shared Source styling is **14 px / 1.55** mono. The shared design-token sizes, native sizes, and editor CSS therefore answer different implementation questions.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Fonts                                        | **The only bundled mobile writing-font asset is `SourceSerif4-latin.woff2`**, 50,936 bytes, inlined into the editor HTML. The build’s inline ceiling is 600 KiB. Mobile has no native bundled font family registration for the other named faces. UI/sans stack, in order: Atkinson Hyperlegible Next Variable, Noto Sans Devanagari Variable, Segoe UI, system-ui, -apple-system, Roboto, Helvetica Neue, Arial, sans-serif. Serif: Source Serif 4 Variable, Noto Serif Devanagari Variable, Georgia, Times New Roman, serif. Mono: JetBrains Mono Variable, Noto Sans Devanagari Variable, ui-monospace, SFMono-Regular, Consolas, Liberation Mono, Menlo, monospace. Mobile reads `appearance.writingFont` with default `serif` despite providing no picker. |
| Radii, spacing, density                      | Shared/native radii **control 6, card 10, popover 10, dialog 14**. Native adds **pill 999**. Shared spacing unit **4**, scale **4, 8, 12, 16, 20, 24, 32, 48**. Native `tight 2`, `xs 4`, `sm 8`, `md 12`, `lg 16`, `xl 24`, `xxl 32`, `xxxl 48`. The 2 dp exception is for stacked text. Shared density defaults to comfortable, with row heights **28 comfortable / 24 compact**. These are shared density tokens, not mobile touch-target sizes.                                                                                                                                                                                                                                                                                                             |
| Motion and elevation                         | Shared **120 / 160 / 200 ms** fast/base/slow, `ease-out`, 4 px enter slide, `respectReducedMotion: true`. NoteSheet independently uses **220 ms**. Native **raised** uses y 2, radius 6, elevation 3, shadow alpha `min(.35, 1.5 × source alpha)`. **Overlay** uses y 8, radius 24, elevation 8, alpha capped at 1. Opacity rounds to 0.001. Native preserves the shadow tint. High-contrast CSS shadows are 2 px rings, converted to zero native shadow, leaving the component border.                                                                                                                                                                                                                                                                         |
| Icons and surfaces                           | Shared **Lucide**, list **16**, toolbar **18**, stroke **1.75**. Individual mobile buttons also specify their own icon sizes. Shared surface default maps app/sidebar to `paper-2`, editor/popover to `paper`, border to `rule`, width to **1**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Other colours in the shared `tokens.ts` tree | Default neutral ramp `#FDFDFC #F7F7F4 #EFEDE9 #E5E3DE #D8D6D0 #C2C0B9 #A6A49D #8B8983 #6F6D67 #57554F #403E3A #282724`. Tag ramp `#B3453C #C0622D #9C7C1C #4E7A46 #2E7A72 #3D6CB8 #5558A8 #7A4FA8 #B14E75 #6F6D67`. Shared tree presets `inkBlue #3056D3`, `blue #2563EB`, `indigo #4F46E5`, `violet #7C3AED`, `rose #C81E4B`, `orange #C2410C`, `amber #B45309`, `green #047857`, `teal #075E5A`. The mobile accent picker exposes the four family-aware accents in the JSON.                                                                                                                                                                                                                                                                                  |

[Shared token tree][tokens] · [Native type, spacing, radii and elevation][native-tokens] · [WebView theme CSS][webview-type] · [Font embedding][font-build]

## 5. Redesign constraints and verification

| Source                                                                                                              | What the redesign must preserve or explicitly change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings-coverage.test.mjs`                                                                                        | Extracts every schema key whose `platforms` contains `'mobile'` and requires a literal `registerApplier('key', …)` in mobile settings. A generic loop alone does not satisfy the test. Current result **8 mobile settings, 9 literal appliers**.                                                                                                                                                                                                                                                                                                                                                |
| `settings-layout.test.mjs`                                                                                          | Exactly one scrolling Settings page. Search is inside it, sticky child `[0]`, minimum 44 and no fixed height. Profile and account content scroll with the page. Theme cards and every segmented control stack below the label. Ordinary switches sit beside it. Search must hide unrelated account/profile content and retain matching rows. Device-kind icons and the pencil on **Rename or remove a device** are checked. The recovery reminder must explain that notes cannot be recovered and contain **Save it now** exactly once. Its test-only density fixture is not a shipped setting. |
| `sheet-state.test.mjs`, `note-info-events.test.mjs`, `screen-memory.test.mjs`                                       | Four ordered tab labels and count-driven fallback. Sheet takes Back before overflow. Relevant events refresh the right note/space. Search query, per-note mode, and one-time heading-scroll memory survive the relevant remounts.                                                                                                                                                                                                                                                                                                                                                               |
| `account-sharing.test.mjs`, `logout.test.mjs`, `space-actions.test.mjs`, `qr.test.mjs`                              | Protect separate own-device and space flows, eight-digit codes, permission/manual-entry fallback, explicit retries, prompt wording, invitation roles, owner protection, device removal versus erase, recovery verification, keyholding states, screen-lock/capture handling, and cancellation/late async results. Typed confirmation, last-device wording, one-time approval, fixed non-inverted QR branding, logo dimensions, and error-correction level are behavioural contracts.                                                                                                            |
| `home-list.test.mjs`, `folders.test.mjs`, `current-space.test.mjs`, `selected-space.test.mjs`, `deeplinks.test.mjs` | Personal-first fallback and remembered selection, Pinned/Recent without duplication, writable/viewer folder gates, valid move destinations, preservation of a failed rename draft, subtree deletion/undo, safe fallback after space removal, and confirmation before saving external shared text.                                                                                                                                                                                                                                                                                               |
| `updates.test.mjs`, `background-sync.test.mjs`                                                                      | Update radios, switches, visible status, download/verification state, Wi-Fi policy, install gating, lifecycle, required-update actions, and service enable/disable behaviour. Accessible labels include **Stable**, **Beta**, **Check for updates automatically**, **Download over mobile data**, **Check for updates**, **Download update**, **Install update**, **Remind me next app start**, **What's new**, and **Update to keep syncing this space**.                                                                                                                                      |
| `no-hex.mjs`, `style-tokens.mjs`, `theme-tokens.test.mjs`                                                           | Mobile screen/component colours come from the theme. `no-hex` scans TSX outside theme/generated for inline 3-/6-digit hex. Style checks also include `App.tsx` and cover font size/weight, radius, literal shadow colours, uppercase text transforms, and off-grid spacing. A `tokens-ignore` exception needs a reason. Existing miniature theme-preview checkbox is one such exception. Native tests enforce five type sizes, two weights, shared radii, pill, spacing, themed shadows, and zero native shadow for the two high-contrast rings.                                                |
| `brand-config.test.mjs`, `build-config.test.mjs`, `bare-bundle.test.mjs`                                            | Native icon/splash assets and platform/build configuration are part of the app surface. The checkout configures portrait orientation, light/dark launch treatment, Android adaptive/monochrome icon inputs, and disables predictive Back. The bundling test creates temporary output.                                                                                                                                                                                                                                                                                                           |
| Route and copy checks                                                                                               | `scripts/qa/route-coverage.mjs` verifies literal destinations against `App.tsx`. It passes for **26** registered routes and does not prove that every route has an incoming UI action. The banned-copy/API check covers mobile jargon such as “notebook”, “core”, “autobase”, and “hypercore” and disallows browser-style prompt/confirm/alert APIs and `Alert.prompt`. Existing native confirmations use `Alert.alert`.                                                                                                                                                                        |

[Mobile test directory][mobile-tests] · [Route coverage][route-test] · [Test baseline][baseline]

**Accessibility.** The mobile design brief calls for **48 × 48 dp** controls, including Undo, disclosure arrows, sheet Close, and keyboard accessories. At **200% text size**, labels wrap and actions stack. Native and editor text should honour Android font scaling. The brief specifies **4.5:1** for text including hints/timestamps and **3:1** for meaningful control outlines/indicators. Links get underlines, changes get words, and selections get a check or bracket. It calls for meaningful TalkBack announcements and immediate transitions with reduced motion. Current code has useful precedents in labelled phrase words/inputs, selected Note Info tabs and invite/update radios, expanded editor overflow, disabled/busy state, polite status regions, error alerts, and permission fallbacks. It also has measurable gaps: 44 dp keyboard targets, a fixed sheet animation, and a WebView viewport that disables user zoom. The manual matrix still marks the tree/editor/dialog screen-reader pass as pending. [Mobile design brief][design] · [Manual test matrix][matrix] · [WebView build][font-build]

**Automated contrast contract.** The shared test checks both `paper` and `paper-2`. Primary ink must reach **7:1** on both and on hover. Secondary ink **4.5:1**, tertiary ink **3:1**, strong control rule **3:1**, device colours **3:1**. Each semantic foreground must reach **4.5:1** on both papers and its own soft fill. Each eligible accent must reach **4.5:1** on both papers. `on-accent` must reach **4.5:1** on accent and accent-hover. On selected, ink must reach **7:1** and accent **3:1**. High contrast raises secondary/tertiary ink to **7:1**, devices to **4.5:1**, accent on paper and `on-accent` on accent to **7:1**, and `rule` on `paper` to **7:1**. The hover foreground threshold remains **4.5:1**. The test also checks the family/mode matrix, required tokens, device slots, labels, source/licence metadata, allowed family writing fonts, and the three mode-setting values. **1,286 checks passed across all 13 families.** [Contrast test][contrast]

**Verification scope.** This was a read-only source audit. I ran the route, settings coverage/layout, theme, contrast, and targeted mobile regressions. The unmodified updater test reproducibly failed at line 131, observing `[]` instead of download progress `[0, 42]`. Its TypeScript harness compiles iteration over a `Set` into an array-length loop. With an **in-memory-only** ES2022 compiler target, the sheet and updater suites passed. I did not run the full root `npm test`, whose bundle tests write output, or verify on a physical phone. [Updater regression][update-test] · [Component harness][harness] · [Mobile tests][mobile-tests]

## 6. Importable palette JSON

I evaluated the checkout’s `palette.ts` with Node’s `--experimental-transform-types`. `themes[family][mode]` is fully expanded with the mobile initial accent. To apply an alternate accent, replace the four matching fields using `accents[choice][mode]`, use `high-contrast` for High contrast light, and preserve Clay’s owned fields. `devices` contains all six colours in every record. `scrim` and `shadow` preserve the exact source CSS because fractional alpha cannot always be represented exactly by an eight-bit hex channel. `scrim-hex` and `shadow-color-hex` give the nearest importable hex equivalents. [Palette source][palette] · [Mobile resolution][native-theme]

```json
{
  "themes": {
    "default": {
      "light": {
        "paper": "#FCFCFD",
        "paper-2": "#F2F4F7",
        "paper-hover": "#E9ECF1",
        "rule": "#E1E5EB",
        "rule-strong": "#80899A",
        "ink": "#1B2333",
        "ink-2": "#586174",
        "ink-3": "#788192",
        "accent": "#075E5A",
        "accent-hover": "#054B47",
        "on-accent": "#FCFCFD",
        "selected": "#E3F1F0",
        "danger": "#C33A3A",
        "warning": "#9A5F00",
        "success": "#2F7D4A",
        "danger-soft": "#FCEFEF",
        "warning-soft": "#FBF0DC",
        "success-soft": "#EBF6EF",
        "devices": {
          "iris": "#5B6CF0",
          "moss": "#3E8E41",
          "amber": "#B87406",
          "rose": "#D14D72",
          "sky": "#1E88C7",
          "plum": "#8E5BB5"
        },
        "scrim": "rgba(21, 25, 31, 0.45)",
        "scrim-hex": "#15191F73",
        "shadow": "0 8px 24px rgba(21, 25, 31, 0.12)",
        "shadow-color-hex": "#15191F1F"
      },
      "dark": {
        "paper": "#15191F",
        "paper-2": "#1B2028",
        "paper-hover": "#232933",
        "rule": "#2A313C",
        "rule-strong": "#66708A",
        "ink": "#E6E9EE",
        "ink-2": "#A2AAB8",
        "ink-3": "#80899A",
        "accent": "#45C4BB",
        "accent-hover": "#66D8CF",
        "on-accent": "#15191F",
        "selected": "#1D3433",
        "danger": "#EF7070",
        "warning": "#E0A82E",
        "success": "#5CC285",
        "danger-soft": "#3A2024",
        "warning-soft": "#372D17",
        "success-soft": "#1B3328",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(0, 0, 0, 0.6)",
        "scrim-hex": "#00000099",
        "shadow": "0 8px 28px rgba(0, 0, 0, 0.55)",
        "shadow-color-hex": "#0000008C"
      }
    },
    "clay": {
      "light": {
        "paper": "#FAF9F5",
        "paper-2": "#F0EEE6",
        "paper-hover": "#E8E6DC",
        "rule": "#E3E1D8",
        "rule-strong": "#83816F",
        "ink": "#1F1E1D",
        "ink-2": "#5E5D59",
        "ink-3": "#87867F",
        "accent": "#A84E38",
        "accent-hover": "#8F4230",
        "on-accent": "#FFFFFF",
        "selected": "#F3E3DC",
        "danger": "#C03A34",
        "warning": "#8A6120",
        "success": "#4A7349",
        "danger-soft": "#F8ECE8",
        "warning-soft": "#F6EEDC",
        "success-soft": "#E9EFE5",
        "devices": {
          "iris": "#5B6CF0",
          "moss": "#3E8E41",
          "amber": "#B87406",
          "rose": "#D14D72",
          "sky": "#1E88C7",
          "plum": "#8E5BB5"
        },
        "scrim": "rgba(31, 30, 29, 0.45)",
        "scrim-hex": "#1F1E1D73",
        "shadow": "0 8px 24px rgba(31, 30, 29, 0.12)",
        "shadow-color-hex": "#1F1E1D1F"
      },
      "dark": {
        "paper": "#262624",
        "paper-2": "#1F1E1D",
        "paper-hover": "#30302E",
        "rule": "#3D3D3A",
        "rule-strong": "#8F8D85",
        "ink": "#F5F4EE",
        "ink-2": "#C2C0B6",
        "ink-3": "#9C9A92",
        "accent": "#D97757",
        "accent-hover": "#E08A6D",
        "on-accent": "#262624",
        "selected": "#3A2E28",
        "danger": "#EF7070",
        "warning": "#E0A82E",
        "success": "#5CC285",
        "danger-soft": "#3B2725",
        "warning-soft": "#363020",
        "success-soft": "#1D2F26",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(0, 0, 0, 0.6)",
        "scrim-hex": "#00000099",
        "shadow": "0 8px 28px rgba(0, 0, 0, 0.55)",
        "shadow-color-hex": "#0000008C"
      }
    },
    "paper": {
      "light": {
        "paper": "#FAF5E9",
        "paper-2": "#F1EAD8",
        "paper-hover": "#E9E2CC",
        "rule": "#E3DCC3",
        "rule-strong": "#857D64",
        "ink": "#2A2314",
        "ink-2": "#574832",
        "ink-3": "#6E5D3C",
        "accent": "#075E5A",
        "accent-hover": "#054B47",
        "on-accent": "#FCFCFD",
        "selected": "#E3F1F0",
        "danger": "#A04036",
        "warning": "#7A5D14",
        "success": "#516B3C",
        "danger-soft": "#F5E0D9",
        "warning-soft": "#F2E9CF",
        "success-soft": "#E9ECD5",
        "devices": {
          "iris": "#5B6CF0",
          "moss": "#3E8E41",
          "amber": "#B87406",
          "rose": "#D14D72",
          "sky": "#1E88C7",
          "plum": "#8E5BB5"
        },
        "scrim": "rgba(42, 35, 20, 0.45)",
        "scrim-hex": "#2A231473",
        "shadow": "0 8px 24px rgba(42, 35, 20, 0.12)",
        "shadow-color-hex": "#2A23141F"
      },
      "dark": {
        "paper": "#221D14",
        "paper-2": "#2A2419",
        "paper-hover": "#352E20",
        "rule": "#3A3325",
        "rule-strong": "#8A7D5C",
        "ink": "#EDE6D3",
        "ink-2": "#B3A98D",
        "ink-3": "#8C8268",
        "accent": "#45C4BB",
        "accent-hover": "#66D8CF",
        "on-accent": "#15191F",
        "selected": "#1D3433",
        "danger": "#E58A80",
        "warning": "#D9B45C",
        "success": "#93B87C",
        "danger-soft": "#3A2822",
        "warning-soft": "#34301E",
        "success-soft": "#263021",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(0, 0, 0, 0.6)",
        "scrim-hex": "#00000099",
        "shadow": "0 8px 28px rgba(0, 0, 0, 0.55)",
        "shadow-color-hex": "#0000008C"
      }
    },
    "nord": {
      "light": {
        "paper": "#ECEFF4",
        "paper-2": "#E5E9F0",
        "paper-hover": "#DCE2EA",
        "rule": "#D8DEE9",
        "rule-strong": "#4C566A",
        "ink": "#2E3440",
        "ink-2": "#3B4252",
        "ink-3": "#4C566A",
        "accent": "#075E5A",
        "accent-hover": "#054B47",
        "on-accent": "#FCFCFD",
        "selected": "#E3F1F0",
        "danger": "#A34850",
        "warning": "#6F5A2E",
        "success": "#3F6C3A",
        "danger-soft": "#F1E3E5",
        "warning-soft": "#EAE4D2",
        "success-soft": "#DFE8DA",
        "devices": {
          "iris": "#5B6CF0",
          "moss": "#3E8E41",
          "amber": "#B87406",
          "rose": "#D14D72",
          "sky": "#1E88C7",
          "plum": "#8E5BB5"
        },
        "scrim": "rgba(46, 52, 64, 0.45)",
        "scrim-hex": "#2E344073",
        "shadow": "0 8px 24px rgba(46, 52, 64, 0.12)",
        "shadow-color-hex": "#2E34401F"
      },
      "dark": {
        "paper": "#2E3440",
        "paper-2": "#3B4252",
        "paper-hover": "#434D5F",
        "rule": "#434C5E",
        "rule-strong": "#8996B5",
        "ink": "#ECEFF4",
        "ink-2": "#D8DEE9",
        "ink-3": "#81A1C1",
        "accent": "#45C4BB",
        "accent-hover": "#66D8CF",
        "on-accent": "#15191F",
        "selected": "#1D3433",
        "danger": "#E6A3AB",
        "warning": "#EBCB8B",
        "success": "#A3BE8C",
        "danger-soft": "#443A44",
        "warning-soft": "#403C2E",
        "success-soft": "#33413A",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(0, 0, 0, 0.6)",
        "scrim-hex": "#00000099",
        "shadow": "0 8px 28px rgba(0, 0, 0, 0.55)",
        "shadow-color-hex": "#0000008C"
      }
    },
    "catppuccin": {
      "light": {
        "paper": "#EFF1F5",
        "paper-2": "#E6E9EF",
        "paper-hover": "#DCE0E8",
        "rule": "#CCD0DA",
        "rule-strong": "#7C7F93",
        "ink": "#3E4155",
        "ink-2": "#4C4F69",
        "ink-3": "#5C5F77",
        "accent": "#075E5A",
        "accent-hover": "#054B47",
        "on-accent": "#FCFCFD",
        "selected": "#E3F1F0",
        "danger": "#CC0F36",
        "warning": "#805600",
        "success": "#256B2A",
        "danger-soft": "#FBE5EA",
        "warning-soft": "#F6EDD6",
        "success-soft": "#DFEBDF",
        "devices": {
          "iris": "#5B6CF0",
          "moss": "#3E8E41",
          "amber": "#B87406",
          "rose": "#D14D72",
          "sky": "#1E88C7",
          "plum": "#8E5BB5"
        },
        "scrim": "rgba(220, 224, 232, 0.7)",
        "scrim-hex": "#DCE0E8B3",
        "shadow": "0 8px 24px rgba(76, 79, 105, 0.12)",
        "shadow-color-hex": "#4C4F691F"
      },
      "dark": {
        "paper": "#1E1E2E",
        "paper-2": "#181825",
        "paper-hover": "#313244",
        "rule": "#313244",
        "rule-strong": "#7F849C",
        "ink": "#CDD6F4",
        "ink-2": "#BAC2DE",
        "ink-3": "#A6ADC8",
        "accent": "#45C4BB",
        "accent-hover": "#66D8CF",
        "on-accent": "#15191F",
        "selected": "#1D3433",
        "danger": "#F38BA8",
        "warning": "#F9E2AF",
        "success": "#A6E3A1",
        "danger-soft": "#3B2530",
        "warning-soft": "#3A3524",
        "success-soft": "#273528",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(17, 17, 27, 0.7)",
        "scrim-hex": "#11111BB3",
        "shadow": "0 8px 28px rgba(0, 0, 0, 0.55)",
        "shadow-color-hex": "#0000008C"
      }
    },
    "rosepine": {
      "light": {
        "paper": "#FFFAF3",
        "paper-2": "#FAF4ED",
        "paper-hover": "#F2E9E1",
        "rule": "#E8DFD2",
        "rule-strong": "#797593",
        "ink": "#464261",
        "ink-2": "#625D7D",
        "ink-3": "#797593",
        "accent": "#075E5A",
        "accent-hover": "#054B47",
        "on-accent": "#FCFCFD",
        "selected": "#E3F1F0",
        "danger": "#A34F66",
        "warning": "#8F6113",
        "success": "#286983",
        "danger-soft": "#F8E8E9",
        "warning-soft": "#F5EEDB",
        "success-soft": "#E3ECEA",
        "devices": {
          "iris": "#5B6CF0",
          "moss": "#3E8E41",
          "amber": "#B87406",
          "rose": "#D14D72",
          "sky": "#1E88C7",
          "plum": "#8E5BB5"
        },
        "scrim": "rgba(70, 66, 97, 0.4)",
        "scrim-hex": "#46426166",
        "shadow": "0 8px 24px rgba(70, 66, 97, 0.12)",
        "shadow-color-hex": "#4642611F"
      },
      "dark": {
        "paper": "#191724",
        "paper-2": "#1F1D2E",
        "paper-hover": "#26233A",
        "rule": "#232034",
        "rule-strong": "#6E6A86",
        "ink": "#E0DEF4",
        "ink-2": "#908CAA",
        "ink-3": "#6E6A86",
        "accent": "#45C4BB",
        "accent-hover": "#66D8CF",
        "on-accent": "#15191F",
        "selected": "#1D3433",
        "danger": "#EB6F92",
        "warning": "#F6C177",
        "success": "#9CCFD8",
        "danger-soft": "#36222E",
        "warning-soft": "#332E20",
        "success-soft": "#1F3339",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(25, 23, 36, 0.7)",
        "scrim-hex": "#191724B3",
        "shadow": "0 8px 28px rgba(0, 0, 0, 0.55)",
        "shadow-color-hex": "#0000008C"
      }
    },
    "gruvbox": {
      "light": {
        "paper": "#FBF1C7",
        "paper-2": "#EBDBB2",
        "paper-hover": "#E4D8B0",
        "rule": "#D5C4A1",
        "rule-strong": "#7C6F64",
        "ink": "#282828",
        "ink-2": "#3C3836",
        "ink-3": "#665C54",
        "accent": "#075E5A",
        "accent-hover": "#054B47",
        "on-accent": "#FCFCFD",
        "selected": "#E3F1F0",
        "danger": "#9D0006",
        "warning": "#7A5A0C",
        "success": "#5D580A",
        "danger-soft": "#F4DED6",
        "warning-soft": "#F3ECD2",
        "success-soft": "#E5E9C2",
        "devices": {
          "iris": "#4E5BE6",
          "moss": "#357F38",
          "amber": "#9C6105",
          "rose": "#B84363",
          "sky": "#1773AB",
          "plum": "#7C4FA0"
        },
        "scrim": "rgba(40, 40, 40, 0.45)",
        "scrim-hex": "#28282873",
        "shadow": "0 8px 24px rgba(40, 40, 40, 0.12)",
        "shadow-color-hex": "#2828281F"
      },
      "dark": {
        "paper": "#282828",
        "paper-2": "#3C3836",
        "paper-hover": "#47413A",
        "rule": "#3C3836",
        "rule-strong": "#A89984",
        "ink": "#EBDBB2",
        "ink-2": "#D5C4A1",
        "ink-3": "#BDAE93",
        "accent": "#45C4BB",
        "accent-hover": "#66D8CF",
        "on-accent": "#15191F",
        "selected": "#1D3433",
        "danger": "#FF7B62",
        "warning": "#FABD2F",
        "success": "#B8BB26",
        "danger-soft": "#3D1F1A",
        "warning-soft": "#3A331C",
        "success-soft": "#2B331C",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(0, 0, 0, 0.6)",
        "scrim-hex": "#00000099",
        "shadow": "0 8px 28px rgba(0, 0, 0, 0.55)",
        "shadow-color-hex": "#0000008C"
      }
    },
    "solarized": {
      "light": {
        "paper": "#FDF6E3",
        "paper-2": "#EEE8D5",
        "paper-hover": "#E5DECB",
        "rule": "#E3DCC6",
        "rule-strong": "#586E75",
        "ink": "#002B36",
        "ink-2": "#073642",
        "ink-3": "#586E75",
        "accent": "#075E5A",
        "accent-hover": "#054B47",
        "on-accent": "#FCFCFD",
        "selected": "#E3F1F0",
        "danger": "#C13331",
        "warning": "#7A5A00",
        "success": "#526300",
        "danger-soft": "#F6E9DE",
        "warning-soft": "#F6F0DE",
        "success-soft": "#EBF1DD",
        "devices": {
          "iris": "#5B6CF0",
          "moss": "#3E8E41",
          "amber": "#B87406",
          "rose": "#D14D72",
          "sky": "#1E88C7",
          "plum": "#8E5BB5"
        },
        "scrim": "rgba(0, 43, 54, 0.4)",
        "scrim-hex": "#002B3666",
        "shadow": "0 8px 24px rgba(0, 43, 54, 0.12)",
        "shadow-color-hex": "#002B361F"
      },
      "dark": {
        "paper": "#002B36",
        "paper-2": "#073642",
        "paper-hover": "#10404E",
        "rule": "#0A3844",
        "rule-strong": "#93A1A1",
        "ink": "#FDF6E3",
        "ink-2": "#93A1A1",
        "ink-3": "#839496",
        "accent": "#45C4BB",
        "accent-hover": "#66D8CF",
        "on-accent": "#15191F",
        "selected": "#1D3433",
        "danger": "#FF6B68",
        "warning": "#D9A400",
        "success": "#A8C400",
        "danger-soft": "#241B1E",
        "warning-soft": "#2A240F",
        "success-soft": "#1A2A0E",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(0, 0, 0, 0.7)",
        "scrim-hex": "#000000B3",
        "shadow": "0 8px 28px rgba(0, 0, 0, 0.55)",
        "shadow-color-hex": "#0000008C"
      }
    },
    "tokyonight": {
      "light": {
        "paper": "#E1E2E7",
        "paper-2": "#D0D5E3",
        "paper-hover": "#D3D8E7",
        "rule": "#C9CDDD",
        "rule-strong": "#565F89",
        "ink": "#1B3A7E",
        "ink-2": "#2E4E9E",
        "ink-3": "#565F89",
        "accent": "#075E5A",
        "accent-hover": "#054B47",
        "on-accent": "#FCFCFD",
        "selected": "#E3F1F0",
        "danger": "#A6262D",
        "warning": "#6F5220",
        "success": "#296048",
        "danger-soft": "#F3DEE1",
        "warning-soft": "#E3E1D0",
        "success-soft": "#D9E5DC",
        "devices": {
          "iris": "#4E5BE6",
          "moss": "#357F38",
          "amber": "#9C6105",
          "rose": "#B84363",
          "sky": "#1773AB",
          "plum": "#7C4FA0"
        },
        "scrim": "rgba(55, 96, 191, 0.35)",
        "scrim-hex": "#3760BF59",
        "shadow": "0 8px 24px rgba(27, 58, 126, 0.12)",
        "shadow-color-hex": "#1B3A7E1F"
      },
      "dark": {
        "paper": "#1A1B26",
        "paper-2": "#16161E",
        "paper-hover": "#292E42",
        "rule": "#232840",
        "rule-strong": "#737AA2",
        "ink": "#C0CAF5",
        "ink-2": "#A9B1D6",
        "ink-3": "#737AA2",
        "accent": "#45C4BB",
        "accent-hover": "#66D8CF",
        "on-accent": "#15191F",
        "selected": "#1D3433",
        "danger": "#F7768E",
        "warning": "#E0AF68",
        "success": "#9ECE6A",
        "danger-soft": "#322338",
        "warning-soft": "#33301F",
        "success-soft": "#26332A",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(0, 0, 0, 0.6)",
        "scrim-hex": "#00000099",
        "shadow": "0 8px 28px rgba(0, 0, 0, 0.55)",
        "shadow-color-hex": "#0000008C"
      }
    },
    "dracula": {
      "dark": {
        "paper": "#282A36",
        "paper-2": "#21222C",
        "paper-hover": "#44475A",
        "rule": "#34384A",
        "rule-strong": "#6272A4",
        "ink": "#F8F8F2",
        "ink-2": "#DCDCCF",
        "ink-3": "#6272A4",
        "accent": "#45C4BB",
        "accent-hover": "#66D8CF",
        "on-accent": "#15191F",
        "selected": "#1D3433",
        "danger": "#FF5555",
        "warning": "#F1FA8C",
        "success": "#50FA7B",
        "danger-soft": "#351E2B",
        "warning-soft": "#4A4614",
        "success-soft": "#1C3A26",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(0, 0, 0, 0.6)",
        "scrim-hex": "#00000099",
        "shadow": "0 8px 28px rgba(0, 0, 0, 0.55)",
        "shadow-color-hex": "#0000008C"
      }
    },
    "github": {
      "light": {
        "paper": "#FFFFFF",
        "paper-2": "#F6F8FA",
        "paper-hover": "#EFF2F5",
        "rule": "#D1D9E0",
        "rule-strong": "#6E7781",
        "ink": "#1F2328",
        "ink-2": "#59636E",
        "ink-3": "#6E7781",
        "accent": "#075E5A",
        "accent-hover": "#054B47",
        "on-accent": "#FCFCFD",
        "selected": "#E3F1F0",
        "danger": "#CF222E",
        "warning": "#9A6700",
        "success": "#1A7F37",
        "danger-soft": "#FFEBE9",
        "warning-soft": "#FFF8C5",
        "success-soft": "#DAFBE1",
        "devices": {
          "iris": "#5B6CF0",
          "moss": "#3E8E41",
          "amber": "#B87406",
          "rose": "#D14D72",
          "sky": "#1E88C7",
          "plum": "#8E5BB5"
        },
        "scrim": "rgba(140, 149, 158, 0.4)",
        "scrim-hex": "#8C959E66",
        "shadow": "0 8px 24px rgba(31, 35, 40, 0.12)",
        "shadow-color-hex": "#1F23281F"
      },
      "dark": {
        "paper": "#0D1117",
        "paper-2": "#161B22",
        "paper-hover": "#21262D",
        "rule": "#30363D",
        "rule-strong": "#8B949E",
        "ink": "#E6EDF3",
        "ink-2": "#8B949E",
        "ink-3": "#6E7681",
        "accent": "#45C4BB",
        "accent-hover": "#66D8CF",
        "on-accent": "#15191F",
        "selected": "#1D3433",
        "danger": "#F85149",
        "warning": "#D29922",
        "success": "#3FB950",
        "danger-soft": "#2E181D",
        "warning-soft": "#2B2410",
        "success-soft": "#122B1B",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(1, 4, 9, 0.7)",
        "scrim-hex": "#010409B3",
        "shadow": "0 8px 28px rgba(0, 0, 0, 0.55)",
        "shadow-color-hex": "#0000008C"
      }
    },
    "oled": {
      "dark": {
        "paper": "#000000",
        "paper-2": "#0A0A0A",
        "paper-hover": "#151515",
        "rule": "#1E1E1E",
        "rule-strong": "#737373",
        "ink": "#F5F5F5",
        "ink-2": "#B8B8B8",
        "ink-3": "#8A8A8A",
        "accent": "#45C4BB",
        "accent-hover": "#66D8CF",
        "on-accent": "#15191F",
        "selected": "#1D3433",
        "danger": "#FF6E6E",
        "warning": "#EBCB8B",
        "success": "#6BCB77",
        "danger-soft": "#2B1418",
        "warning-soft": "#282313",
        "success-soft": "#10251A",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(0, 0, 0, 0.75)",
        "scrim-hex": "#000000BF",
        "shadow": "0 8px 28px rgba(0, 0, 0, 0.9)",
        "shadow-color-hex": "#000000E6"
      }
    },
    "high-contrast": {
      "light": {
        "paper": "#FFFFFF",
        "paper-2": "#F1F3F6",
        "paper-hover": "#DDE1E8",
        "rule": "#4B5567",
        "rule-strong": "#2B3342",
        "ink": "#0B1220",
        "ink-2": "#232B3B",
        "ink-3": "#3A4457",
        "accent": "#005753",
        "accent-hover": "#003D3A",
        "on-accent": "#FFFFFF",
        "selected": "#CFE8E6",
        "danger": "#8F1D1D",
        "warning": "#6B4200",
        "success": "#1A5C32",
        "danger-soft": "#F6DADA",
        "warning-soft": "#F5E4C4",
        "success-soft": "#D3EBDB",
        "devices": {
          "iris": "#3A48C8",
          "moss": "#1F6B22",
          "amber": "#805000",
          "rose": "#A81F48",
          "sky": "#0B5C8F",
          "plum": "#6A3A94"
        },
        "scrim": "rgba(11, 18, 32, 0.7)",
        "scrim-hex": "#0B1220B3",
        "shadow": "0 0 0 2px #2B3342",
        "shadow-color-hex": "#2B3342"
      },
      "dark": {
        "paper": "#000000",
        "paper-2": "#0A0A0A",
        "paper-hover": "#1A1A1A",
        "rule": "#E6E6E6",
        "rule-strong": "#FFFFFF",
        "ink": "#FFFFFF",
        "ink-2": "#E6E6E6",
        "ink-3": "#D4D4D4",
        "accent": "#45C4BB",
        "accent-hover": "#66D8CF",
        "on-accent": "#15191F",
        "selected": "#1D3433",
        "danger": "#FF7A7A",
        "warning": "#FFD400",
        "success": "#63F175",
        "danger-soft": "#2A0A0A",
        "warning-soft": "#2A2400",
        "success-soft": "#052A0E",
        "devices": {
          "iris": "#8591FF",
          "moss": "#5FB462",
          "amber": "#D9982B",
          "rose": "#EC7092",
          "sky": "#4AA8E0",
          "plum": "#B38AD6"
        },
        "scrim": "rgba(0, 0, 0, 0.85)",
        "scrim-hex": "#000000D9",
        "shadow": "0 0 0 2px #FFFFFF",
        "shadow-color-hex": "#FFFFFF"
      }
    }
  },
  "accents": {
    "teal": {
      "light": { "accent": "#075E5A", "accent-hover": "#054B47", "on-accent": "#FCFCFD", "selected": "#E3F1F0" },
      "dark": { "accent": "#45C4BB", "accent-hover": "#66D8CF", "on-accent": "#15191F", "selected": "#1D3433" },
      "high-contrast": { "accent": "#005753", "accent-hover": "#003D3A", "on-accent": "#FFFFFF", "selected": "#CFE8E6" }
    },
    "iris": {
      "light": { "accent": "#4737CE", "accent-hover": "#3A2CB8", "on-accent": "#FCFCFD", "selected": "#E8E8FB" },
      "dark": { "accent": "#A1AAFF", "accent-hover": "#B7BDFF", "on-accent": "#15191F", "selected": "#262A4B" },
      "high-contrast": { "accent": "#2F27B8", "accent-hover": "#211B8C", "on-accent": "#FFFFFF", "selected": "#DADCF8" }
    },
    "plum": {
      "light": { "accent": "#8A2C9E", "accent-hover": "#732284", "on-accent": "#FCFCFD", "selected": "#F3E6F6" },
      "dark": { "accent": "#DD97EE", "accent-hover": "#E8B2F4", "on-accent": "#15191F", "selected": "#3A2442" },
      "high-contrast": { "accent": "#6E1E82", "accent-hover": "#52155F", "on-accent": "#FFFFFF", "selected": "#EBD5F0" }
    },
    "graphite": {
      "light": { "accent": "#4A5363", "accent-hover": "#343B47", "on-accent": "#FCFCFD", "selected": "#E6E9EE" },
      "dark": { "accent": "#B4BCC9", "accent-hover": "#D0D6DF", "on-accent": "#15191F", "selected": "#2A313C" },
      "high-contrast": { "accent": "#2B3340", "accent-hover": "#1A2029", "on-accent": "#FFFFFF", "selected": "#D8DCE3" }
    }
  }
}
```

[app]: ../../apps/mobile/App.tsx
[nav]: ../../apps/mobile/src/nav.tsx
[screens]: ../../apps/mobile/src/screens
[components]: ../../apps/mobile/src/components
[deeplinks]: ../../apps/mobile/src/deeplinks.ts
[editor]: ../../apps/mobile/src/screens/Editor.tsx
[info]: ../../apps/mobile/src/components/noteinfo
[onboarding]: ../../apps/mobile/src/screens/Onboarding.tsx
[account]: ../../apps/mobile/src/account
[account-section]: ../../apps/mobile/src/screens/AccountSection.tsx
[qr]: ../../packages/shared/src/qr-style.ts
[settings]: ../../apps/mobile/src/screens/Settings.tsx
[schema]: ../../packages/shared/src/settings.ts
[mobile-settings]: ../../apps/mobile/src/settings.tsx
[updates]: ../../apps/mobile/src/updates
[backup]: ../../docs/user/backup.md
[keyboard]: ../../apps/mobile/src/editor
[toolbar]: ../../packages/shared/src/format-toolbar.ts
[editor-package]: ../../packages/editor/src
[commands]: ../../packages/editor/src/commands.ts
[slash]: ../../packages/editor/src/slash.ts
[markdown]: ../../packages/editor/src/markdown.ts
[android-alert]: ../../node_modules/react-native/Libraries/Alert/Alert.js#L130
[native-theme]: ../../apps/mobile/src/theme/index.tsx
[native-tokens]: ../../apps/mobile/src/theme/tokens.ts
[palette]: ../../packages/shared/src/palette.ts
[tokens]: ../../packages/shared/src/tokens.ts
[themes-doc]: ../../docs/user/themes.md
[webview-type]: ../../packages/editor/src/live-preview-theme.ts
[font-build]: ../../packages/editor/build-html.mjs
[mobile-tests]: ../../apps/mobile/test
[route-test]: ../../scripts/qa/route-coverage.mjs
[baseline]: ../../docs/developers/test-baseline.md
[design]: ../../design/mobile/LAYFLAT.md
[matrix]: ../../docs/developers/test-matrix.md
[contrast]: ../../packages/shared/test/contrast.test.mjs
[update-test]: ../../apps/mobile/test/updates.test.mjs#L131
[harness]: ../../apps/mobile/test/component-harness.mjs
