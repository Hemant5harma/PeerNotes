**I’d build In Register.** You type a sentence on Laptop. Two small marks at the corner of the page sit slightly apart. When Phone confirms it has that edit, the marks line up and the corner reads **Synced to Phone**. It gives PeerNotes a recognizable interaction, explains why a second device matters, and leaves the writing surface quiet.

The other finalists are **Catchword**, for finding your way back to an exact sentence, and **Common Table**, for making it obvious who can read what you’re about to write.

## What all five designs share

- **Writing starts in one action.** `New note` puts the caret in a blank note in the current writable folder. `Find` searches titles and bodies in the selected space. A first-time user lands in Personal. A Viewer in Family gets an explicitly labelled `Write in Personal` action.
- **Sync answers with evidence.** The current desktop shell can say “Up to date” after a clean local save. These concepts distinguish `Saved here`, `Saved here · Phone online`, and `Synced to Phone`. The last label requires confirmation of the latest edit from that named device, a new signal the shell would need. A subsequent edit resets the claim. `Save failed · Retry` takes precedence. On Home, the same control opens the selected space’s device summary. [Current desktop status logic](../../apps/desktop/src/shell/StatusBar.tsx#L46)
- **Access has two clear entry points.** `Your devices` holds Laptop, Phone, Studio PC and device linking by QR or eight-digit code with **Allow** on the existing device. `People` belongs to the shared space. In these examples, Family has **you plus three other people**. Its roster shows roles, and an admin approves each join through a single-use, 24-hour invite.
- **AI consent belongs to the proposed change.** AI starts Off. Each space offers Off, Read, or Read & write. On the host handling the request, the review names the space, note and action, shows the change, and offers `Allow once` and `Deny`. An approved note edit has a before-edit snapshot and Undo in History. Mobile can open that history. Ordinary writing has no AI furniture.
- **The visual systems fit the existing themes.** The palettes below are examples from the shipped families. Across their ten light and dark examples, body ink clears 8.7:1 and action text clears 4.6:1 on the specified surfaces. Essential labels use full-strength text. Mobile controls get 48 dp targets, motion has a static equivalent, and the existing high-contrast theme keeps its stronger values. `Live` opens the Live, Source and Reading choices. Selection tools and the note menu keep formatting, backlinks, attachments and export within reach.

## 1. In Register — first choice

_Write on one sheet whose exposed edges tell you which of your devices has received the latest edit._

Printers use registration marks to tell whether layers of ink line up. Here, the marks belong to actual devices. There is one title, one caret and one editable note. Selecting the marked corner tells you, for example, that Phone has this edit and Studio PC is offline. On a first device, the same corner simply reads **Only on this device**.

- **The Index tab** exchanges the desktop sheet for a shingled index. Each exposed strip has a full note title. A folder tab takes you down one level, a breadcrumb takes you up, and the space name opens the space picker. On mobile, this index _is_ Home. `Find a note` and `New note` sit above it, and tapping any title opens the sheet. Back returns to the same strip and scroll position.
- **The sheet has three working edges.** The top corner opens device status, the space tab opens People, and a small `History` cut in the sheet opens dated versions. A pending AI edit appears as a proof slip at that cut. Opening it reveals the affected passage and approval controls.
- **The usability risk is suggesting multiple editable copies.** Device edges carry names and delivery states only. Note titles appear once. The words `Waiting for Phone` remain readable throughout the brief alignment motion, so someone can understand the state on their first edit.
- **The Paper family gives it a tactile surface.** Light uses `#FAF5E9` paper, `#F1EAD8` surround, `#2A2314` ink and `#075E5A` teal. Dark uses `#221D14`, `#2A2419`, `#EDE6D3` and `#45C4BB`. Source Serif 4 carries the note, Atkinson Hyperlegible Next the index, and JetBrains Mono the receipt times. Square shoulders, a single clipped corner and fine grain outside the text do the visual work. A receipt moves its mark four pixels in 120 ms.

```prompt-desktop
Render a polished PeerNotes desktop app as a flat, edge-to-edge 1440 × 900 screenshot, 16:10. Warm stock #F1EAD8 surrounds one 960 px writing sheet in #FAF5E9. Across the top place a lowercase p with three linked peers in its bowl, a cut tab labelled “Index”, the clickable path “Family / Travel”, then “Find” and a filled #075E5A “New note” button at right. At the sheet’s upper-right corner expose two 4 px paper edges. Their tiny teal and iris registration crosses align precisely beside “Synced to Phone”. Set “Trip to Lisbon” in 46 px Source Serif 4, above “Take the first ferry to Cacilhas.” and two real checkboxes, “Book the ferry” and “Pack a notebook”. Keep the editable column 610 px wide with generous margins. Cut a small “History” tab into its lower edge. Use #2A2314 ink, Atkinson Hyperlegible Next controls, JetBrains Mono receipt detail, subtle grain only in the surround. Crisp, restrained print finishing.
```

```prompt-mobile-home
Render a finished PeerNotes Android home screen, flat app pixels, portrait 432 × 936, 9:19.5. The interface is a thumb index made of warm cut paper. In the safe top area put a small linked-peer p, a clear “Family” space selector and a people button labelled “You + 3”. Beneath it, a tappable pair of offset register marks reads “Sync · Laptop offline”. Give the next row to a wide outlined “Find a note” field and a solid teal “New note” button. In the lower two-thirds, one stepped folder tab reads “Travel ›”. Three broad shingled strips expose the complete titles “Trip to Lisbon”, “Quarterly plan” and “Reading list”. Each strip has an unobstructed 56 px touch area. Use #FAF5E9 stock, #F1EAD8 backing, #2A2314 ink and #075E5A teal. Atkinson Hyperlegible Next labels, Source Serif 4 titles, JetBrains Mono small device detail. Show the faintest grain between the strips.
```

```prompt-mobile-editor
Render a high-fidelity PeerNotes Android editor in dark Paper, a flat 432 × 936 portrait screen, 9:19.5. A narrow top row holds “‹ Index” and “Family / Travel”. Directly beneath, at the top-right cut corner of one full-width writing sheet, show two registration marks offset by four pixels. Beside them put two clearly readable lines, “Saved here” and “Waiting for Laptop”. The writing begins 32 px from the left with the Source Serif 4 title “Trip to Lisbon”, the sentence “Take the first ferry to Cacilhas.”, a small heading “Saturday” and a checkbox “Book the ferry”. Leave open room below the caret. Put “Find”, “Live ▾” and “New note” on one quiet bottom row above the safe area, keyboard dismissed. Use #221D14 paper, #2A2419 exposed edge, #EDE6D3 ink and #45C4BB emphasis. Atkinson Hyperlegible Next controls and JetBrains Mono device detail. Precise paper edges, matte surround, smooth text surface.
```

## 2. Common Table — third choice

_Opening a space sets a table for everyone who can read what you’re about to write._

Family has four places around its rim. Jo’s name stays there when Jo goes offline because the seat means **Jo has access**. Your linked devices have a separate, plainly labelled Sync control. The most valuable moment comes before typing the first word, when the difference between a Personal note and a Family note is visible.

- **On desktop, the middle of the table is the current destination.** Select `Family` to change spaces. Select a folder on the table runner to replace its contents with the next level. Select a note and a writing leaf opens across the middle. `Find` and `New note` are always on the near lip. On mobile, the rear half of the oval fits above the open folder or note. `Table` returns to contents. Each name stays horizontal and tappable.
- **The rim explains permissions.** A place card opens the person’s role. `People` opens the full roster and admin join requests. `History` at the foot of the writing leaf brings a dated version onto the table. An AI request waits on the near lip as `Review AI edit`, and expands only when selected.
- **The risk is an empty-feeling Personal space or a crowded large group.** Personal contracts to a single shallow curve labelled `Only you`. At large text sizes or with many members, the rim becomes one `People` button with a count and an ordinary roster. The text gains the recovered space.
- **The Clay family makes it warm without imitating wood.** Light uses `#FAF9F5` paper, `#F0EEE6` tabletop, `#1F1E1D` ink and `#A84E38` terracotta. Dark uses `#262624`, `#1F1E1D`, `#F5F4EE` and `#D97757`. Atkinson Hyperlegible Next gives names equal weight, Source Serif 4 gives the writing leaf a distinct voice, and JetBrains Mono handles times. The oval recedes in 160 ms as the leaf opens. Its surface is flat, unvarnished colour.

```prompt-desktop
Create a realistic, production-quality PeerNotes desktop screenshot, flat 1440 × 900, 16:10. Use a dark matte oval table almost the width of the window, viewed directly from above as a simple graphic shape. A small linked-peer p and “Family ▾” sit above it at left, a device icon and “Synced to Phone” at right. Four horizontal place labels sit along the far curved rim, “You”, “Mira”, “Jo”, “Sam”. In the middle, one warm rectangular writing leaf opens across the oval. Put “Family / Plans” above the large title “Quarterly plan”, then “Leave one Sunday free each month.” and a checkbox “Book a cabin”. On the near lip place “Table” at left, “Find” and a terracotta “New note” at right. Use #1F1E1D tabletop, #262624 leaf, #F5F4EE lettering, #8F8D85 rim and #D97757 emphasis with dark button text. Source Serif 4 writing, Atkinson Hyperlegible Next names and controls, JetBrains Mono metadata. Broad calm margins and a clearly visible caret.
```

```prompt-mobile-home
Create a high-fidelity PeerNotes Android home screen as a flat portrait 432 × 936 render, 9:19.5. Top row has “Family ▾” and a separate linked-device control “Sync · Laptop online”. A broad pale oval rises from the middle of the screen. Place four small horizontal name tabs on its rear arc reading “You”, “Mira”, “Jo”, “Sam”. In the open centre of the oval put a folder row “Travel ›”, then two large selectable note titles “Trip to Lisbon” and “Reading list”, each with a short first line. The near rim ends above two easy thumb targets “Find” and “New note”. Use #FAF9F5 background, #F0EEE6 oval, #1F1E1D text, #83816F rim and #A84E38 primary button with white text. Atkinson Hyperlegible Next for names and controls, Source Serif 4 for notes, JetBrains Mono for small device detail. Keep the geometry flat, the lettering horizontal and the centre airy.
```

```prompt-mobile-editor
Render a polished PeerNotes mobile editor as a flat 432 × 936 Android screenshot, portrait 9:19.5. Top-left “‹ Table” returns to the space. Top-right a small device button reads “Synced to Laptop”. Just below, one shallow curved rim carries “Family · You + 3” with a people glyph. A single straight-sided writing leaf extends down from that curve, filling most of the screen. Set “Quarterly plan” in large Source Serif 4, then “Leave one Sunday free each month.”, a heading “Together” and checkboxes “Book a cabin” and “Call Nan”. Keep the text left aligned with 28 px margins. At the near edge above the safe area place “Find”, “Live ▾” and “New note” in a single restrained row. Use dark clay #1F1E1D, writing surface #262624, lettering #F5F4EE and terracotta #D97757. Atkinson Hyperlegible Next controls, JetBrains Mono metadata. Keyboard dismissed, soft matte colours, clear editing caret.
```

## 3. Counterpoint

_Pick up what you wrote on Phone by following its line through yesterday’s notes._

A musical score can show independent parts on one time axis. Here each line belongs to a device, and each note appears at its most recent edit. The design answers a familiar retrieval question unusually well: “What was I working on from my phone on the train?”

- **Desktop Home** lays time left to right. Selecting a titled mark opens the note directly beneath it and contracts the score to a shallow strip. **Mobile Home** turns time vertically. Each note becomes a generous row where a device line meets a time. Both offer a space selector, nested folder picker, `Find`, `New note` and `Today`. `All notes` gives an alphabetical route when the writer remembers the title.
- **A mark identifies the last writing device.** A separate Sync button reports current connectivity and delivery. The space name opens People. A note’s `History` redraws the score using its actual saved versions. An AI proposal sits above that score as a pending review slip. Approval records the before-edit snapshot.
- **The risk is asking users to decode a chart to open a note.** Every mark also has a title button, device name and time. Colliding marks become a counted group with a chronological list. Edits from shared-space writers stay visible even if their device is unfamiliar.
- **Nord supplies the score paper.** Light uses `#ECEFF4`, `#E5E9F0`, `#2E3440` and iris `#4737CE`. Dark uses `#2E3440`, `#3B4252`, `#ECEFF4` and `#A1AAFF`. Use Atkinson Hyperlegible Next for device names, JetBrains Mono for times and Source Serif 4 for notes. Circles, diamonds and squares distinguish tracks. The only texture is the ruled score. Opening a note contracts the rules once.

**Desktop prompt**

```text
Render a high-fidelity PeerNotes desktop workspace as a flat 1440 × 900 screenshot, 16:10. Across the top place “Family ▾”, “Travel ▾”, “Find”, “New note” and “Sync · Phone online”. Below is a shallow 140 px time score on #3B4252, with three fine horizontal rules labelled “Laptop”, “Phone”, “Studio PC”. A circle, diamond and square distinguish the tracks. The Phone diamond at “08:15” has a short vertical leader pointing to the open note below. Give the lower two-thirds to one continuous #2E3440 writing surface. Set “Trip to Lisbon” over “We can reach the ferry before nine.” and a checkbox “Pack the tickets”. Use #ECEFF4 ink, #A1AAFF primary controls, small #D9982B device marks. Atkinson Hyperlegible Next UI, JetBrains Mono times, Source Serif 4 prose. Keep the score precise and the 620 px writing measure uncluttered.
```

**Mobile home prompt**

```text
Render a polished PeerNotes Android home screen, flat 432 × 936 portrait, 9:19.5. Top row has a linked-peer p, “Family ▾” and “Sync · Laptop online”. Next row has a broad “Find” field and iris “New note” button. Below, a vertical time score occupies the leftmost 38 px. Three thin rules carry distinct circle, diamond and square stops. Beside the stops set large readable entries grouped under “Today” and “Yesterday”: “Trip to Lisbon” with “Phone · 08:15”, “Quarterly plan” with “Laptop · 07:40”, and “Reading list” with “Studio PC · 18:20”. Leave breathing room between entries. Put “Folders” and “All notes” at the foot. Use #ECEFF4 ground, #E5E9F0 score band, #2E3440 text and #4737CE actions with white button text. Atkinson Hyperlegible Next labels, Source Serif 4 titles, JetBrains Mono times. Crisp flat linework.
```

**Mobile editor prompt**

```text
Render a realistic PeerNotes Android note editor, flat portrait 432 × 936, 9:19.5. The dark top row reads “‹ Notes” at left and “Synced to Laptop” at right. Under it put the path “Family / Travel”. One short horizontal score line ends at a diamond labelled “Phone · 08:15”. Align that diamond vertically with the first letter of the open title “Trip to Lisbon”. Below, use a spacious single text column with “We can reach the ferry before nine.”, the heading “Morning” and a checkbox “Pack the tickets”. End the score line above the prose. Bottom thumb row contains “Find”, “Live ▾”, “New note”. Use #2E3440 background, #3B4252 header, #ECEFF4 writing, #A1AAFF controls and #D9982B diamond. Source Serif 4 prose, Atkinson Hyperlegible Next controls and JetBrains Mono timestamp. Keyboard dismissed, sharp accessible text.
```

## 4. Catchword — second choice

_Find a note by the words you remember, or leave a private place in a sentence and pick it up on your other device._

Printers once repeated a word at the foot of a page to show what followed. In PeerNotes a phrase becomes a working return address. Select **Keep my place** at “the first ferry” on Laptop. When you open Family on Phone, those words bring you back into the live note. The position syncs through Personal. The excerpt is resolved from the shared note on a device that still has access.

- **Home is a typographic index.** At rest it shows your kept passage and recent titles. Type `ferry` and the matches align on the word _ferry_, with enough text on either side to recognize the sentence. Select one and the note opens at that passage. Desktop uses a wide printed line. Mobile wraps each match in reading order. On both, the space name switches spaces, `Folders` drills down the hierarchy, and `New note` starts writing. Back restores the query and selected result.
- **The margin earns its space.** A narrow bracket marks your arrival. A `Mentioned in Reading list` line takes you through a real backlink. The top margin carries Sync and the Family byline opens People. History compares dated text at the passage when an anchor survives. AI review quotes the original and proposed wording with the note title attached.
- **The risk is a stale or ambiguous phrase after a live merge.** Store a relative text position with the private bookmark. If the passage disappears, open the note with `Phrase changed` and an in-note search. The user can always recover through the title or folder.
- **The default family gives the typography room.** Light uses `#FCFCFD`, `#F2F4F7`, `#1B2333` and `#4737CE`. Dark uses `#15191F`, `#1B2028`, `#E6E9EE` and `#A1AAFF`. Source Serif 4 carries quotations and prose, Atkinson Hyperlegible Next the bylines, and JetBrains Mono the search term. Hairline leaders and one square bracket replace cards. The arrival highlight fades in 120 ms while the page holds still.

```prompt-desktop
Render a finished typographic PeerNotes desktop app, flat edge-to-edge 1440 × 900 screenshot, 16:10. An unboxed white broadside fills the window. A slim top line has the linked-peer p, “Family / Travel”, “Find”, “New note” and a device control “Synced to Phone”. Start one 650 px writing column at x=360. Above its 52 px Source Serif 4 title “Trip to Lisbon”, set the small return link “‹ Results for ferry”. Body text reads “Take the first ferry to Cacilhas.” Underline only “ferry” in iris, with a delicate square bracket in the margin aligned to that sentence. A small clickable “Keep my place” sits at the end of the line. Below a second short paragraph, “Meet Jo by the ticket window.”, print the underlined backlink “Mentioned in Reading list”. Use #FCFCFD paper, #1B2333 ink, #4737CE links, #E8E8FB highlight. Atkinson Hyperlegible Next controls, JetBrains Mono query text. Beautiful spacing, flush-left editorial type, a quiet visible caret.
```

```prompt-mobile-home
Create a production-quality PeerNotes Android home screen, flat 432 × 936 portrait, 9:19.5. Use a single clean typographic surface in #FCFCFD. The safe top row contains “Family ▾”, “Folders” and “Sync · Laptop online”. Beneath, set a wide ruled “Find a phrase” input beside an iris “New note” button. Mid-screen print the small label “My place” above one beautiful large Source Serif 4 quotation, “Take the first ferry to Cacilhas.” A narrow #4737CE bracket catches the word “ferry”. Directly underneath put the actionable line “Open in Trip to Lisbon”. In the bottom third, two compact index entries pair “Quarterly plan” with “Leave one Sunday free.” and “Reading list” with “Books for the train.” Use #1B2333 ink, #F2F4F7 subtle field fill, #4737CE action colour, white button text. Atkinson Hyperlegible Next controls and JetBrains Mono search type. Generous line spacing and simple horizontal rules.
```

```prompt-mobile-editor
Render a high-fidelity dark PeerNotes Android editor as a flat 432 × 936 screen, portrait 9:19.5. Top navigation reads “‹ My place” and “Synced to Laptop”, with “Family / Travel” immediately below. The open note is a typographic page with 28 px margins. Set “Trip to Lisbon” in 36 px Source Serif 4, followed by “Take the first ferry to Cacilhas.” Place one thin iris bracket beside this line and a double underline under “ferry”, showing the exact place kept on the other device. Continue with “Meet Jo by the ticket window.” and a checkbox “Book the ferry”. Leave ample open space, then a small live backlink “Mentioned in Reading list”. Bottom row has “Find”, “Live ▾” and “New note”. Use #15191F paper, #1B2028 bottom surface, #E6E9EE text and #A1AAFF links. Atkinson Hyperlegible Next controls, JetBrains Mono search details, crisp serif body and a visible caret. Keyboard dismissed.
```

## 5. Proof Window

_Open a note from a contact sheet of real passages, then lay a saved version or proposed edit over the paragraph it would change._

Four crop marks frame a readable fragment of each note on Home. Open one and the marks expand to frame the editor. The distinctive interaction is **Compare**. The affected paragraph stays in one place while `Current` and `Proposed`, or two dated versions, alternate inside the frame. This gives the user a way to judge a change on a narrow phone screen.

- **Desktop Home** is a contact sheet of titles and live text excerpts. The space selector and clickable folder path sit above it. A folder opens a fresh sheet at the next level. A blank frame labelled `New note` creates a note immediately. **Mobile Home** uses two columns, collapsing to one with large type. `Find` filters the current space. The editor keeps a direct route back to the same frame.
- **The four corners serve different actions.** The upper edge holds Sync and the space’s People control. `History` opens the version picker. A writable AI proposal offers `Review`, which opens Compare with explicit approval controls. If a live edit changes the passage under review, the preview refreshes before approval. Someone can also read the full Before and After passages in sequence.
- **The risk is turning a writing app into a review tool.** In ordinary Live mode, only the small corner marks remain. Home previews use real text at reading size. A longer note gets a shorter excerpt. Complex Markdown changes can expand to a full textual comparison.
- **The GitHub family gives it the precision of an optical instrument.** Light uses `#FFFFFF`, `#F6F8FA`, `#1F2328` and plum `#8A2C9E`. Dark uses `#0D1117`, `#161B22`, `#E6EDF3` and `#DD97EE`. Source Serif 4 sets the proofs, Atkinson Hyperlegible Next labels the controls, and JetBrains Mono sets version times. The surfaces are smooth, the corners square, and switching versions uses a brief opacity change.

**Desktop prompt**

```text
Render a polished PeerNotes desktop workspace, flat 1440 × 900 screenshot, 16:10. Show one open note, “Quarterly plan”, during an explicitly opened AI review. Top row reads “Family / Plans”, “Find”, “New note” and “Synced to Phone”. Centre a 680 px text column on #FFFFFF. Set the large title in Source Serif 4, followed by “Leave one Sunday free each month.” Frame just the next paragraph with four precise plum crop marks. Directly above it put a compact “Current | Proposed” switch with Proposed selected. Inside the frame the proposed sentence reads “Book the cabin by Friday.” Underneath place “Deny” and a filled “Allow once” button. Keep the surrounding note fully readable. Use #F6F8FA control surfaces, #1F2328 text and #8A2C9E actions with white button text. Atkinson Hyperlegible Next controls, JetBrains Mono version detail. Precise optical alignment and calm empty margins.
```

**Mobile home prompt**

```text
Render a finished PeerNotes Android home screen as a flat portrait 432 × 936 screenshot, 9:19.5. The top line has the linked-peer p, “Family ▾” and “Sync · Laptop offline”. Below it place a full-width “Find a note” input and a clickable folder path “Folders / Plans”. Fill the middle with a two-by-two photographic contact sheet made entirely of real typography. Four separated L-shaped crop marks define each frame. First frame reads “New note” with a pencil symbol. The other three read “Quarterly plan”, “Reading list” and “Trip to Lisbon”. Each has one readable excerpt, respectively “Leave one Sunday free.”, “Books for the train.” and “Take the first ferry.” Use #0D1117 ground, #161B22 frame interiors, #E6EDF3 text and #DD97EE crop marks. Source Serif 4 previews, Atkinson Hyperlegible Next labels, JetBrains Mono small metadata. Strong line spacing and comfortable gaps between touch targets.
```

**Mobile editor prompt**

```text
Render a high-fidelity PeerNotes Android note editor as a flat portrait 432 × 936 screen, 9:19.5. A slim top row holds “‹ Notes” and a device control “Synced to Laptop”. Below it set the path “Family / Plans”. Place four short, isolated plum crop marks just outside a single broad writing field. Inside set the 36 px Source Serif 4 title “Quarterly plan”, the sentence “Leave one Sunday free each month.”, a heading “April” and two checkboxes “Book a cabin” and “Call Nan”. A small “History” button sits along the lower-right frame edge. Keep the writing field tall and the caret visible. Along the bottom put “Find”, “Live ▾” and “New note”. Use #FFFFFF paper, #F6F8FA controls, #1F2328 ink and #8A2C9E marks. Atkinson Hyperlegible Next UI and JetBrains Mono version detail. Clean optical finish, keyboard dismissed.
```

## Design critique

| Rank  | Concept          | Originality and everyday use                                                                                                                                                                               | Buildability in React/Electron and React Native                                                                                                                      | Accessibility pressure point                                                                                                                  |
| ----- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **In Register**  | The page edge communicates something particular to this product. It earns its place every time someone moves between devices. Its value depends on trustworthy wording in the interval after a local save. | CSS and layered native Views can draw the sheet cheaply. The substantial work is exposing and invalidating a per-device acknowledgement for the current edit.        | Give the corner one plain-language accessible value. Coalesce announcements while typing so a screen reader can finish the sentence.          |
| **2** | **Catchword**    | Phrase search is familiar. A private return address inside a shared, changing sentence is the original move. It helps both solitary writers and families.                                                  | Both shells can reuse space search and the editor. Accurate match locations, private synced anchors and recovery after deletion are the meaningful additions.        | Read each result aloud as a complete sentence followed by its note title. At large type, let the highlighted word move with natural wrapping. |
| **3** | **Common Table** | The strongest visual identity at a glance. It makes access understandable before a sensitive sentence gets written. Someone who uses only Personal gets less from the metaphor.                            | A CSS ellipse and rounded native Views are straightforward. Existing membership and role data do most of the work. Responsive placement of names needs care.         | Keep names horizontal, give each a rectangular target, and expose the full roster in a predictable reading order.                             |
| **4** | **Counterpoint** | Excellent for “I wrote it on my phone yesterday.” Dense libraries and people who recall titles more readily than times favour the alphabetical index.                                                      | Electron can position title buttons on a grid. React Native can virtualize chronological rows. Aggregating coincident marks is the main design and engineering cost. | Every entry needs a title, device and time in one accessible row. The score must stay usable with motion disabled and device colours removed. |
| **5** | **Proof Window** | The strongest approval and history experience. The contact sheet takes more room than a title index, and the signature comparison is an occasional task for many writers.                                  | Crop marks and previews are inexpensive on both platforms. Holding the right paragraph steady across text reflow, tables and rich Markdown is the hard part.         | Provide persistent Current and Proposed buttons, labelled additions and removals, and a linear Before/After reading order.                    |

The deciding prototype test for **In Register** is a single sentence typed while Phone is offline. Ask the writer, “Where is that sentence saved?” Reconnect Phone and ask, “Can you pick it up there now?” If both answers are obvious within seconds, PeerNotes has a visual identity that teaches its most important promise.

TOP3: 1 in-register, 4 catchword, 2 common-table
