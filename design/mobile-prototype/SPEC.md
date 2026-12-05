# PeerNotes mobile prototype

Open `index.html` directly in a browser. Board shows twenty independent starting states at actual size. The expand button beside a caption opens that frame in Single. Inside Single, the phone’s Back button and Escape retrace app navigation. The arrows above the phone load the previous or next design frame.

Use `index.html?screen=editor-writing&theme=default&mode=dark&accent=teal&w=360` for a repeatable writing capture. Supported widths are 360 and 412. Add `view=board` for a complete board. Search accepts `q`, including an empty value for recent searches. Today uses the local date unless `date=2026-12-05` is supplied. The note header accepts the fixture states `sync=local`, `synced`, `only` and `failed` through the same `sync` parameter.

## Measurements for React Native

One CSS pixel represents one dp. Font sizes below are sp at the default system scale. Paired type measurements give size and line height.

| Element                   | Value                                                                                                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Viewport                  | 360 × 800 or 412 × 800, Android status inset 24, gesture inset 24                                                                                                                           |
| UI family and weights     | Atkinson Hyperlegible Next, regular 400 and semibold 600                                                                                                                                    |
| UI type                   | Display 28/36, title 20/28, body 16/22, secondary 14/20, metadata 12/16                                                                                                                     |
| Note title and headings   | Writing face, title 28/36 at 600, section headings 20/28 at 600                                                                                                                             |
| Writing                   | Source Serif 4, 17 sp with 1.6 leading (27.2 dp)                                                                                                                                            |
| Reading                   | Source Serif 4, 18 sp with 1.7 leading (30.6 dp)                                                                                                                                            |
| Source                    | JetBrains Mono, 14 sp with 1.6 leading (22.4 dp)                                                                                                                                            |
| Measure                   | 16 dp gutters, adjustable to 12, 16, 20, 24 or 32 dp                                                                                                                                        |
| Spacing                   | 4, 8, 12, 16, 24, 32, 48 dp. The 2 dp tight token pairs stacked lines.                                                                                                                      |
| Corners                   | Controls 6, cards 10, popovers 10, sheets and dialogs 14, pills 999 dp                                                                                                                      |
| Controls                  | 48 × 48 dp minimum target, including disclosures, keyboard tools and sheet controls                                                                                                         |
| Icons                     | Local Lucide nodes, 24-unit viewBox, 20–24 dp, 1.75 dp stroke at the 24-unit reference size                                                                                                 |
| Navigation                | App bar 56, browsing bar 64, reading and selection bars 56 dp, plus system insets                                                                                                           |
| Lists                     | Comfortable notes 80, compact notes 56, standard actions and tree rows at least 48 dp                                                                                                       |
| Library                   | 85% of the viewport up to 320 dp. Each tree level adds 16 dp. At level three, the disclosure drills into the branch.                                                                        |
| Details                   | 400 dp initial height, expands to 92% of the area between system bars. The header offers expansion and accepts a vertical drag. A 600 dp container breakpoint provides the right-pane hook. |
| Keyboard and insert panel | 48 dp accessory row, 304 dp input surface, then the 24 dp gesture inset. The recent commands occupy 48 dp and four 64 dp command rows fit in the same footprint.                            |
| Focus and rules           | Keyboard focus uses 2 dp of accent and 3 dp in High contrast. Decorative rules are 1 dp. Inputs and essential boundaries use rule-strong.                                                   |
| Identity and place        | Device dots are 8 dp and accompanied by names. The kept paragraph has a 2 dp accent rule and 12 dp inset.                                                                                   |

Writing keeps a 12 dp gap above the accessory row and 64 dp of scrolling room at document end. Panels enter in 160 ms and appear immediately with reduced motion enabled.

Each phone uses a vertical flex stack. Use a flexing ScrollView for the content, sibling views for the Android insets and accessory row, and a horizontal ScrollView for wide tables and filter chips. The shell border and rounded viewport belong to the design board. Native system bars own their own backgrounds.

## States and controls

- Spaces returns to the library list. Tapping the active Spaces destination or the space-name button opens Library. New note focuses the body and inherits the current folder. The destination chip can change both space and folder before typing. A first nonblank line supplies an untitled draft’s list title.
- Each note carries its local edit and receipt state. A local edit shows **Saved here**. The **Synced to Laptop** fixture represents an acknowledgement of that edit. **Save failed · Retry** retains the draft. The single-device fixture reads **Only on this device**.
- Reading keeps Library, Find in note, Edit and Details in reach. Downward scrolling hides that row. An upward scroll or a tap on the page brings it back. The outline lands on the chosen heading. Tables pan horizontally inside the document.
- In Live, the editable body supports native text selection. The selected-text frame includes a repeatable selection of “first ferry”. A real selection updates the accessory row. The insert panel replaces the input surface. A long press on Undo invokes Redo.
- Typography applies to the paragraph preview and the open note. Reading adds 1 sp and 0.1 leading to the writing values. The Source view exposes the note’s Markdown. Typewriter scrolling and Focus mode are separate switches.
- Search opens with recent searches from the bottom tab. The direct Search frame starts with “ferry”. Filter chips have a 32 dp face inside a 48 dp target. A check marks each active filter. Filters intersect. A result opens at the matched passage, and Back restores the query, scope and position.
- Interactive notes, folder operations, settings and command order live in the current review session. Reloading a deep link restores its starting fixture. The keyboard depicts Android’s IME. The body, title and Source field accept keyboard input. Device receipts, presence, access and history use sample data.

## Palette and files

`tokens.js` contains 13 families with 24 actual variants. The generator calls the shared family and accent resolvers. Clay uses its owned terracotta values. High contrast light uses the strong accent set and High contrast dark the bright dark set. Dracula and OLED expose only dark mode. Meaningful small text, including hints and timestamps, uses ink-2.

| Files                                              | Contents                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------- |
| `index.html`, `prototype.css`, `note-settings.css` | Offline entry, shell, native metrics, screens, editor and settings styles |
| `model.js`, `ui.js`                                | Sample notes, state, shared components and token application              |
| `library.js`, `editor.js`, `settings.js`           | Frame layouts                                                             |
| `app.js`, `interactions.js`, `editing.js`          | Navigation, capture, selection, formatting and settings behaviour         |
| `build-tokens.mjs`, `tokens.js`                    | Palette generator and checked-in browser data                             |
| `icons.js`, `LUCIDE-LICENSE.txt`                   | SVG nodes from the installed Lucide distribution and licence              |
| `fonts/`                                           | The three Latin variable WOFF2 files and their licences                   |
| `lisbon.jpg`                                       | Local sample attachment, generated with ImageGen                          |
| `verify.mjs`, `previews/`                          | Headless verification and six 1:1 PNG captures                            |

The sample attachment was generated with the built-in ImageGen tool using this prompt.

> Photorealistic natural travel snapshot attached to a family note. Wide landscape photograph from the Cacilhas ferry on the Tagus, looking towards Lisbon's hilly riverside: tightly spaced pale cream façades, faded terracotta roofs, a small white commuter ferry far in the middle distance, calm blue-green water in foreground. Soft late morning daylight, realistic handheld phone photograph, ordinary natural colors. No typography, borders, interface or watermark.

## Regeneration and checks

Run these commands from the repository root with Node 24. Opening the prototype requires only its checked-in files.

```sh
node --experimental-transform-types design/mobile-prototype/build-tokens.mjs
node design/mobile-prototype/verify.mjs --screenshots
```

The verifier accepts a Chromium executable through `BROWSER_PATH`. It compares the generated tokens to the inventory, checks frame geometry and touch targets, exercises the main navigation paths, and opens both a file URL and a loopback static server. The previews cover PeerNotes light and dark, Paper light, Nord dark, OLED black, and High contrast light.

## Account, devices and sharing

Account screens reuse the 56 dp app bar, Lucide icons, action rows, switches and bottom sheets. Forms have 16 dp side gutters, 24 dp top and bottom padding, and 16 dp between sections. Welcome uses 48 dp top padding and keeps its actions at the bottom. Interactive targets are at least 48 × 48 dp.

| Component              | Measurements                                                                                                                                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Labelled field         | 14/20 sp label, 4 dp label gap, 48 dp input, 50 dp outer height including the 1 dp border, 12 dp horizontal inset, 6 dp corners                                                                                                                         |
| Notice                 | 12 dp padding and icon gap, 20 dp icon, 14/20 sp text, 1 dp border, 10 dp corners                                                                                                                                                                       |
| Recovery words         | Two equal columns, 12 rows at 28 dp minimum, 8 dp vertical and 12 dp horizontal padding, 24 dp number gutter, 8 dp number-to-word gap, 10 dp corners                                                                                                    |
| Device and member rows | 64 dp minimum for summary rows, 20 dp kind icon, 16/22 sp name, 14/20 sp secondary text, 12/16 sp version or status. The device badge uses 4 dp vertical and 8 dp horizontal padding with pill corners.                                                 |
| Pairing and invite QR  | 240 × 240 dp pairing card and 220 × 220 dp invite card, 12 dp padding, 10 dp corners. The branded tile is 53 dp or 48 dp respectively, with 6 dp white padding and 14 dp backing corners. Both QR displays use level H and fixed dark modules on white. |
| Pairing code           | Two groups of four tabular digits at 28/36 sp, weight 600, with 0.08 em tracking. The device link starts at 10:00.                                                                                                                                      |
| Scanner                | 224 × 224 dp viewfinder, 2 dp outline, 14 dp corners, 24 dp gap to the hint. The manual-entry action has 8 dp vertical and 16 dp horizontal margins.                                                                                                    |
| Centered confirmation  | 24 dp outer inset and inner padding, 12 dp content gap, 1 dp border, 14 dp corners. Actions wrap with an 8 dp gap. Role changes use the shared 64 dp bottom-sheet header.                                                                               |

Use `?screen=<id>&account-state=<state>` to preview alternate states. Recovery uses `locked` or `no-lock`, scanning uses `denied` or `blocked`, people uses `role`, `delete` or `non-owner`, joining uses `entry` or `waiting`, and logout uses `last-device` or `typed`.

## History, AI, system settings and tablet

- **Version and AI review.** Use 16 dp page gutters and a 10 dp diff card with a 1 dp rule. Stack Before above After. Each row has 12 dp padding and a 4 dp label-to-text gap. Labels are 14/20 at 600 and text is 16/22 at 400. Label Removed and Added in words, then use the danger and success tints with a 2 dp strike or underline on the changed words. Restore keeps a snapshot of the current text first.
- **Review actions and notices.** Footer controls have 48 dp minimum targets, 12 dp horizontal button padding, an 8 dp gap, 8 dp vertical footer padding, and 16 dp side gutters. Notices use a 10 dp radius, a 1 dp rule, 12 dp padding, and 16 dp side gutters.
- **AI access and system settings.** Reuse 48 dp minimum action rows and 56 dp minimum switch rows with 40 × 24 dp switches. AI access uses three equal segments and displays the controlling device. A desktop-hosted policy is read-only on the phone. Updates uses 48 dp minimum radio targets with 20 dp circles and 8 dp selected dots. The determinate progress track is 4 dp high with pill ends.
- **Image viewer.** Hide the status inset and keep the 24 dp gesture inset. Use a 56 dp Close bar, a flexing contained image, and Share, Save and Copy in 56 dp action targets. The caption uses 12/16 type with 12 dp vertical and 16 dp horizontal padding. The native viewer supports 1×–4× pinch zoom.
- **Empty, loading and error.** Center the empty-state title and primary action in a region at least 144 dp high with a 12 dp gap. Reveal skeletons after 200 ms. Each 80 dp row uses 12 and 8 dp bars at 60% and 85% of the inner width, spaced 8 dp apart. The Retry banner uses 12 dp padding and an 8 dp gap. Position the Undo toast 12 dp from each side and 8 dp above the bottom of the content area.
- **Tablet.** At 1280 × 800 dp, keep Library and Details in persistent 320 dp sidebars with 1 dp dividers included in those widths. The center pane is 640 dp in this frame and inherits the 680 dp measure cap and 16 dp default gutters. Keep the 24 dp system insets. Outline uses 48 dp minimum rows and jumps within the center pane.
