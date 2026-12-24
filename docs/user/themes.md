# Themes

Open **Settings → Appearance** to try a theme. Choose **System**, **Light** or
**Dark**, then select a thumbnail to preview a sample note. **See all** shows
the complete collection. Dark-only themes stay dark even in light mode.
Choose **Show code & table** on desktop or **Expand preview** on Android
to check how the colours work with other kinds of content.
Choose **Apply theme** to switch or **Cancel** to discard the preview.
Writing, layout and motion preferences take effect immediately.

## Create a personal theme

Choose a starting theme and select **Create theme**. Give the copy a name.
Choose **Light** or **Dark** to edit that set of colours. Change the page,
sidebar, text and accent with six-digit hex values. Desktop also offers a
colour picker. On Android, tap a colour swatch to pick from featured themes.
**Build from accent** suggests matching colours for this mode.
**Generate light colours** or **Generate dark colours** replaces the other set.
Check both previews and choose a writing font. If contrast is too low,
**Fix contrast** adjusts the colours for readability.

**Save & apply** stores the theme under **My themes** in your Personal space.
Linked devices can select it after syncing and reopening Appearance.
The applied selection is cached on each device, so you can start writing
offline. Apply a changed copy again on another device to use its latest colours.
Select a personal theme to edit, duplicate or delete it. **Undo** reverses
the last application or deletion while the panel is open. Resetting Appearance
keeps the saved themes.

How PeerNotes themes work, where the palettes come from, and every place an
official palette value was adjusted to meet our contrast thresholds. The model
and thresholds are described below; the data
lives in `packages/shared/src/palette.ts`.

## Model

A theme **family** has a light and/or a dark **variant**:

```ts
ThemeFamily = { id, label, light?: ThemeColors, dark?: ThemeColors,
               defaultAccent, accents?, writingFont?, licence, source }
```

Desktop and mobile cache two settings for startup.

- `appearance.theme` — the family id (default `default`) or a validated snapshot of a personal theme.
- `appearance.mode` — `system` (default), `light` or `dark`.

If a family lacks the requested variant, the one it has is used (`resolveVariant`).
`data-theme` (family) and `data-mode` live on `<html>`; `data-mode="system"`
follows the OS through a `@media (prefers-color-scheme: dark)` block per
family. `themeCss()` also emits fixed `--preview-<family>-<mode>-paper|ink|accent`
variables for the picker cards.

### Accents

Most families offer teal, iris, plum and graphite through `appearance.accent`.
**Clay**, **Harbour** and **Dusk** use their own accents. Personal themes
store a separate accent for each mode.
The high-contrast family uses the strong `high-contrast` accent set in its
light variant and the bright dark-mode set in its dark variant.

## Families

| id              | Label         | Variants            | Palette                                                                        | Licence   | Source                                               |
| --------------- | ------------- | ------------------- | ------------------------------------------------------------------------------ | --------- | ---------------------------------------------------- |
| `default`       | PeerNotes     | light, dark         | PeerNotes                                                                      | PeerNotes | `packages/shared/src/palette.ts`                     |
| `clay`          | Clay          | light, dark         | PeerNotes (own)                                                                | PeerNotes | `packages/shared/src/palette.ts`                     |
| `paper`         | Paper         | light (sepia), dark | PeerNotes                                                                      | PeerNotes | `packages/shared/src/palette.ts`                     |
| `nord`          | Nord          | light, dark         | Nord (Polar Night / Snow Storm / Frost / Aurora)                               | MIT       | <https://www.nordtheme.com/docs/colors-and-palettes> |
| `catppuccin`    | Catppuccin    | Latte, Mocha        | Catppuccin palette.json v1.8.0                                                 | MIT       | <https://github.com/catppuccin/palette>              |
| `rosepine`      | Rosé Pine     | Dawn, Main          | Rosé Pine palette.json                                                         | MIT       | <https://github.com/rose-pine/palette>               |
| `gruvbox`       | Gruvbox       | light, dark         | gruvbox `colors/gruvbox.vim`                                                   | MIT/X11   | <https://github.com/morhetz/gruvbox>                 |
| `solarized`     | Solarized     | light, dark         | Solarized (Ethan Schoonover)                                                   | MIT       | <https://github.com/altercation/solarized>           |
| `tokyonight`    | Tokyo Night   | Day, Night          | tokyonight.nvim (`colors/storm.lua`, `colors/night.lua`, generated Day values) | MIT       | <https://github.com/folke/tokyonight.nvim>           |
| `dracula`       | Dracula       | dark only           | Dracula theme specification                                                    | MIT       | <https://spec.draculatheme.com/>                     |
| `github`        | GitHub        | light, dark         | GitHub Primer colour system                                                    | MIT       | <https://primer.style/foundations/color>             |
| `oled`          | OLED black    | dark only           | PeerNotes (own)                                                                | PeerNotes | `packages/shared/src/palette.ts`                     |
| `harbour`       | Harbour       | dark only           | PeerNotes (own)                                                                | PeerNotes | `packages/shared/src/palette.ts`                     |
| `dusk`          | Dusk          | dark only           | PeerNotes (own)                                                                | PeerNotes | `packages/shared/src/palette.ts`                     |
| `high-contrast` | High contrast | light, dark         | PeerNotes (own)                                                                | PeerNotes | `packages/shared/src/palette.ts`                     |

**Clay** is a warm, low-chroma theme with a serif writing font
(`writingFont: 'serif'`; Paper sets it too). Light: paper `#FAF9F5`, ink
`#1F1E1D`, accent `#A84E38` (white text). Dark: paper `#262624`, ink
`#F5F4EE`, accent `#D97757` (dark text on the accent). It is a PeerNotes
design; no other product, company or font is referenced by it.

**Harbour** and **Dusk** are dark-only PeerNotes designs. Harbour combines
deep green and mint. Dusk uses a muted plum background with lavender links.
Each keeps its own accent. Make a copy to change it.

## Contrast thresholds

`packages/shared/test/contrast.test.mjs` checks every family × variant ×
accent: `ink` ≥ 7:1 on paper, paper-2 and hover; `ink2` ≥ 4.5:1; `ink3` ≥ 3:1;
`accent` ≥ 4.5:1 on paper and paper-2; `onAccent` ≥ 4.5:1 on accent and
hover; `ink` ≥ 7:1 and `accent` ≥ 3:1 on selected; `ruleStrong` ≥ 3:1;
`danger`/`warning`/`success` ≥ 4.5:1 on paper, paper-2 and their soft
backgrounds; device colours ≥ 3:1. The high-contrast family raises ink2/ink3
to 7:1, devices to 4.5:1 and accent/onAccent to 7:1, and requires `rule` ≥ 7:1.

**A palette that fails is adjusted, never the threshold.** Community palettes
are low-contrast by design, so several official values could not reach these
numbers; every deviation from the published palette is listed below. Surfaces
(paper/paper2/hover/rules) and ink always keep the official values except
where noted.

### Adjustments to official palettes

Shared adjustments:

- **User accents (all families)**: the light accents (teal `#0B7A75` →
  `#075E5A`, iris `#4F46E5` → `#4737CE`, plum `#9333A8` → `#8A2C9E`) were
  darkened to hold 4.5:1 on the darkest community light surface (Tokyo Night
  Day bg_dark `#D0D5E3`), not just the default theme's paper-2. The dark
  accents (teal `#3FBFB6` → `#45C4BB`, iris `#9AA3FF` → `#A1AAFF`, plum
  `#D98CEC` → `#DD97EE`) were brightened for Nord's Polar Night nord1.
- **Device colours**: every family reuses the PeerNotes per-mode device sets;
  Tokyo Night Day and Gruvbox light use a deeper light set because the
  standard chips fall below 3:1 on their darker surfaces.

Nord: light `danger`/`warning`/`success` use darkened Aurora colours (nord11
`#BF616A` → `#A34850`; the yellow/green anchors are `#6F5A2E`/`#3F6C3A`);
dark `danger` nord11 brightened `#E6A3AB`; dark hover `#4C566A` → `#434D5F`
(7:1 for ink).

Catppuccin: Latte `ink` deepened `#4C4F69` → `#3E4155` (7:1 fails on mantle;
official text becomes ink2); Latte `warning`/`success` use darkened yellow/
green (`#805600`/`#256B2A`, the official yellow `#DF8E1D` and green `#40A02B`
sit near 3:1); Latte `danger` red `#D20F39` → `#CC0F36` (4.5:1 on mantle).

Rosé Pine: Dawn `danger` love `#B4637A` → `#A34F66`, Dawn `warning` gold
`#EA9D34` → `#8F6113`, Dawn ink2 is a darkened subtle `#625D7D` (4.5:1);
Dawn/other roles official. Main uses official roles (love/gold/foam/iris).

Gruvbox: light semantic colours use darkened faded variants (yellow `#B57614`
→ `#7A5A0C`, green `#79740E` → `#5D580A`; faded_red `#9D0006` passes as-is);
dark `danger` bright_red `#FB4934` → `#FF7B62`, dark hover dark2 `#504945` →
`#47413A` (7:1 for ink).

Solarized: light ink moves to base03 `#002B36` (base01 `#586E75`, the intended
content text, is only 5:1 — it becomes ink3); light warning/success darkened
(`#7A5A00`/`#526300` — official yellow `#B58900` and green `#859900` are
~3:1); dark danger/warning/success brightened (`#FF6B68`/`#D9A400`/`#A8C400`).

Tokyo Night: Day fg `#3760BF` is only 4.5:1, so Day ink/ink2 are darkened
navy (`#1B3A7E`/`#2E4E9E`; official fg_dark `#6172B0` becomes too light for
4.5:1 and is not used); Day semantic colours darkened for the darker surfaces;
Day hover `#C4C8DA` (bg_highlight) → `#D3D8E7` (7:1 for ink). Night keeps the
official values except a brightened ruleStrong (`#737AA2`, dark5) since
comment `#565F89` misses 3:1.

Dracula: official values throughout; ink2 is a dimmed fg `#DCDCCF` (the
palette has no secondary fg); danger-soft tuned so bright_red keeps 4.5:1.

GitHub: official Primer values throughout (canvas, fg, fg-muted, border,
accent `#0969DA`/`#4493F8`, danger, attention, success, muted backgrounds);
ruleStrong uses fg-subtle and ink3 fg-subtle (dark) for 3:1.

PeerNotes palettes (default, Clay, Paper, OLED black, High contrast dark)
are our own; Clay's light accent is `#A84E38` (the upstream `#C96442` is only
3.7:1 on `#FAF9F5`); Clay dark keeps `#D97757` with dark text.
